import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAICompatibleTTSPlayer } from "./tts-players";
import { DEFAULT_TTS_CONFIG } from "./types";
import { fetchOpenAITTSAudio } from "./cloud-tts";

vi.mock("./cloud-tts", async importOriginal => ({
  ...await importOriginal<typeof import("./cloud-tts")>(),
  fetchOpenAITTSAudio: vi.fn(),
}));

const config = { ...DEFAULT_TTS_CONFIG, openaiTtsVoice: "zf_001", rate: 1.3 };
const pending = () => new Promise<never>(() => {});

describe("GPU speech playback", () => {
  let player: OpenAICompatibleTTSPlayer;
  let ctx: { state: string; currentTime: number; resume: ReturnType<typeof vi.fn>; decodeAudioData: ReturnType<typeof vi.fn> };
  let initialState: string;
  beforeEach(() => {
    vi.useFakeTimers();
    initialState = "running";
    vi.mocked(fetchOpenAITTSAudio).mockReset().mockResolvedValue(new Uint8Array([0, 1]));
    class Audio {
      state = initialState;
      currentTime = 0;
      destination = {};
      outputLatency = 0.1;
      resume = vi.fn(async () => {this.state = "running";});
      suspend = async () => {this.state = "suspended";};
      close = async () => {this.state = "closed";};
      createGain = () => ({connect: vi.fn()});
      createBufferSource = () => ({connect: vi.fn(), start: vi.fn()});
      decodeAudioData = vi.fn(async () => ({duration: 1, numberOfChannels: 1, getChannelData: () => new Float32Array([0, 0.1])}));
      constructor() {ctx = this;}
    }
    vi.stubGlobal("AudioContext", Audio);
    player = new OpenAICompatibleTTSPlayer();
    player.onStateChange = vi.fn();
    player.onChunkChange = vi.fn();
    player.onPreparation = vi.fn();
    player.onError = vi.fn();
    player.onEnd = vi.fn();
  });
  afterEach(() => { player.stop(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("wakes a suspended device and starts only after the audio clock advances", async () => {
    initialState = "suspended";
    await player.speak(["测试。"], config);
    expect(ctx.resume).toHaveBeenCalled();
    expect(player.onStateChange).not.toHaveBeenCalledWith("playing");
    ctx.currentTime = 0.1;
    await vi.advanceTimersByTimeAsync(120);
    expect(player.onStateChange).toHaveBeenCalledWith("playing");
    expect(player.onChunkChange).toHaveBeenCalledWith(0,1);
    ctx.currentTime = 1;
    await vi.advanceTimersByTimeAsync(120);
    expect(player.onEnd).not.toHaveBeenCalled();
    ctx.currentTime = 1.11;
    await vi.advanceTimersByTimeAsync(120);
    expect(player.onEnd).toHaveBeenCalledOnce();
    expect(player.onError).not.toHaveBeenCalled();
  });

  it.each(["synthesis", "decode", "device"])("ends a stalled %s with an actionable error", async stage => {
    if (stage === "synthesis") vi.mocked(fetchOpenAITTSAudio).mockImplementation(pending);
    const speaking = player.speak("页面卡住。", config);
    if (stage === "decode") ctx.decodeAudioData.mockImplementation(pending);
    await vi.advanceTimersByTimeAsync(46_000);
    await speaking;
    expect(player.onError).toHaveBeenCalledOnce();
    expect(player.onEnd).not.toHaveBeenCalled();
    expect(player.onStateChange).not.toHaveBeenCalledWith("playing");
  });

  it("waits on sentence two only after the preceding audio has finished", async () => {
    let release!: (value: Uint8Array) => void;
    vi.mocked(fetchOpenAITTSAudio).mockResolvedValueOnce(new Uint8Array([1]))
      .mockImplementationOnce(() => new Promise(done => {release = done;}));
    const speaking = player.speak(["第一句。","第二句。"], config);
    await vi.advanceTimersByTimeAsync(20);
    ctx.currentTime = 0.5;
    await vi.advanceTimersByTimeAsync(120);
    expect(player.onChunkChange).toHaveBeenLastCalledWith(0,2);
    expect(player.onPreparation).not.toHaveBeenCalledWith("synthesizing",1);
    ctx.currentTime = 1.12;
    await vi.advanceTimersByTimeAsync(120);
    expect(player.onPreparation).toHaveBeenLastCalledWith("synthesizing",1);
    expect(player.onEnd).not.toHaveBeenCalled();
    release(new Uint8Array([1]));
    await speaking;
    ctx.currentTime = 1.5;
    await vi.advanceTimersByTimeAsync(120);
    expect(player.onChunkChange).toHaveBeenLastCalledWith(1,2);
    ctx.currentTime = 2.3;
    await vi.advanceTimersByTimeAsync(120);
    expect(player.onEnd).toHaveBeenCalledOnce();
  });

  it("drains the first sentence before reporting a failed prefetch for sentence two", async () => {
    vi.mocked(fetchOpenAITTSAudio).mockResolvedValueOnce(new Uint8Array([1]))
      .mockRejectedValueOnce(new Error("HTTP 503"));
    await player.speak(["第一句。","缺失的第二句。","第三句。"], config);
    ctx.currentTime = 0.55;
    await vi.advanceTimersByTimeAsync(120);
    expect(ctx.state).toBe("running");
    expect(player.onError).not.toHaveBeenCalled();
    expect(player.onChunkChange).toHaveBeenLastCalledWith(0,3);
    ctx.currentTime = 1.06;
    await vi.advanceTimersByTimeAsync(120);
    expect(ctx.state).toBe("running");
    ctx.currentTime = 1.11;
    await vi.advanceTimersByTimeAsync(120);
    expect(ctx.state).toBe("closed");
    expect(player.onError).toHaveBeenCalledWith(expect.objectContaining({message:"HTTP 503"}),1);
    expect(player.onEnd).not.toHaveBeenCalled();
  });

  it("rejects an all-silent response instead of presenting it as narration", async () => {
    const speaking = player.speak("无声片段。",config);
    ctx.decodeAudioData.mockResolvedValue({duration: 1, numberOfChannels: 1, getChannelData: () => new Float32Array(100)});
    await speaking;
    expect(player.onError).toHaveBeenCalledOnce();
    expect(player.onStateChange).not.toHaveBeenCalledWith("playing");
    expect(player.onEnd).not.toHaveBeenCalled();
  });

  it("resumes an interrupted device and does not expire an intentional pause", async () => {
    await player.speak(["第一页。","第二页。"],config);
    ctx.currentTime = 0.2;
    await vi.advanceTimersByTimeAsync(120);
    player.pause();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(player.onError).not.toHaveBeenCalled();
    player.resume();
    ctx.state = "suspended";
    await vi.advanceTimersByTimeAsync(120);
    expect(ctx.resume).toHaveBeenCalled();
    ctx.currentTime = 1.4;
    await vi.advanceTimersByTimeAsync(120);
    expect(player.onChunkChange).toHaveBeenCalledWith(1,2);
    ctx.currentTime = 2.2;
    await vi.advanceTimersByTimeAsync(120);
    expect(player.onEnd).toHaveBeenCalledOnce();
  });

  it("cancels an unresolved decoder when the user starts another page", async () => {
    const first = player.speak("第一页。",config);
    ctx.decodeAudioData.mockImplementation(pending);
    await vi.advanceTimersByTimeAsync(100);
    const second = player.speak("新页面。",config);
    await first;
    await second;
    ctx.currentTime = 1.2;
    await vi.advanceTimersByTimeAsync(120);
    expect(player.onEnd).toHaveBeenCalledOnce();
    expect(player.onError).not.toHaveBeenCalled();
  });
});
