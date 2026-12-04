import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_TTS_CONFIG, type TTSConfig } from "./types";

// fetchEdgeTTSAudio 始终立即 resolve，使消费循环快速抵达 decodeAndSchedule；
// 时序闸门改由下面的 decodeAudioData mock 控制。
vi.mock("./edge-tts", () => ({
  fetchEdgeTTSAudio: vi.fn(async () => new ArrayBuffer(8)),
}));

const { EdgeTTSPlayer, BrowserTTSPlayer } = await import("./tts-players");

// 每次 decodeAudioData 调用都把 resolver 收集起来，便于手动控制某个 run 的解码完成时机。
let decodeResolvers: Array<(buf: unknown) => void>;
let createdSources: Array<{
  stop: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
}>;

function installAudioMock() {
  decodeResolvers = [];
  createdSources = [];
  class MockAudioContext {
    state = "running";
    currentTime = 0;
    destination = {};
    createGain() {
      return { connect: vi.fn(), gain: { value: 1 } };
    }
    createBufferSource() {
      const source = {
        buffer: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
      createdSources.push(source);
      return source;
    }
    decodeAudioData() {
      return new Promise((resolve) => {
        decodeResolvers.push(resolve);
      });
    }
    resume() {
      return Promise.resolve();
    }
    suspend() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  }
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = MockAudioContext;
}

// 反复让出微任务队列，推动被 await 暂停的消费循环前进到下一个闸门。
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const cfg: TTSConfig = { ...DEFAULT_TTS_CONFIG, engine: "edge" };

describe("EdgeTTSPlayer — per-run runId isolation (#372 reentrancy slice)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    installAudioMock();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("被取代的旧 run 解码完成后不再触发 onChunkChange", async () => {
    const player = new EdgeTTSPlayer();
    const onChunk = vi.fn();
    player.onChunkChange = onChunk;

    // Run A：停在 decodeAudioData（resolver[0]）。
    player.speak(["a0"], cfg);
    await flush();
    expect(decodeResolvers.length).toBe(1);

    // Run B 在同一单例上取代 run A；其解码（resolver[1]）保持 pending，故 run B 不会触发 onChunkChange。
    player.speak(["b0"], cfg);
    await flush();
    expect(decodeResolvers.length).toBe(2);

    // 在 run A 已被取代之后，才让它的解码完成。
    decodeResolvers[0]({ duration: 1 });
    await flush();

    // 旧 run 必须完全失活——不得有进度回调泄漏。
    expect(onChunk).not.toHaveBeenCalled();
  });

  it("stop() 后旧 run 的在途解码完成不再触发 onChunkChange 或排程音频", async () => {
    const player = new EdgeTTSPlayer();
    const onChunk = vi.fn();
    player.onChunkChange = onChunk;

    // run 停在 decodeAudioData（resolver[0]）。
    player.speak(["a0"], cfg);
    await flush();
    expect(decodeResolvers.length).toBe(1);

    // stop() 不 bump runId，仅置 _playing=false。
    player.stop();
    await flush();

    // 在 stop() 之后才让解码完成——续体须靠 _playing=false 在守卫处 bail。
    decodeResolvers[0]({ duration: 1 });
    await flush();

    expect(onChunk).not.toHaveBeenCalled();
  });

  it("stop() immediately stops an already scheduled audio source", async () => {
    const player = new EdgeTTSPlayer();

    player.speak(["a0"], cfg);
    await flush();
    expect(decodeResolvers.length).toBe(1);

    decodeResolvers[0]({ duration: 1 });
    await flush();
    expect(createdSources.length).toBe(1);

    player.stop();

    expect(createdSources[0].stop).toHaveBeenCalledTimes(1);
    expect(createdSources[0].disconnect).toHaveBeenCalledTimes(1);
  });

  it("resume() 在重入下 reject 不会从 speak() 抛出未处理拒绝", async () => {
    class SuspendedRejectingCtx {
      state = "suspended";
      currentTime = 0;
      destination = {};
      createGain() {
        return { connect: vi.fn(), gain: { value: 1 } };
      }
      createBufferSource() {
        return { buffer: null, connect: vi.fn(), start: vi.fn() };
      }
      decodeAudioData() {
        return new Promise(() => {}); // 永不 resolve
      }
      resume() {
        return Promise.reject(new Error("InvalidStateError"));
      }
      suspend() {
        return Promise.resolve();
      }
      close() {
        return Promise.resolve();
      }
    }
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = SuspendedRejectingCtx;

    const player = new EdgeTTSPlayer();
    const p1 = player.speak(["a0"], cfg); // 停在 await resume()（reject）
    player.speak(["b0"], cfg); // 取代 run A，bump runId
    await flush();
    await expect(p1).resolves.toBeUndefined(); // run A 干净返回，未 reject
    player.stop();
  });

  it("fires onError instead of onEnd when Edge TTS returns no audio", async () => {
    const { fetchEdgeTTSAudio } = await import("./edge-tts");
    vi.mocked(fetchEdgeTTSAudio).mockRejectedValueOnce(
      new Error("Edge TTS WebSocket error: 403 Forbidden"),
    );

    const player = new EdgeTTSPlayer();
    const onError = vi.fn();
    const onEnd = vi.fn();
    player.onError = onError;
    player.onEnd = onEnd;

    await player.speak(["你好，世界"], cfg);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]?.message).toContain("403 Forbidden");
    expect(onEnd).not.toHaveBeenCalled();
  });
});

describe("system voice navigation", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("reports a failed sentence even when more page text remains", () => {
    vi.useFakeTimers();
    const queue: SpeechSynthesisUtterance[] = [];
    const synth = {speaking:true, getVoices:()=>[], cancel:vi.fn(), speak:(u:SpeechSynthesisUtterance)=>queue.push(u)};
    vi.stubGlobal("window", {speechSynthesis:synth});
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(readonly text:string) {} });
    const player = new BrowserTTSPlayer();
    player.onError = vi.fn();
    player.onEnd = vi.fn();
    player.speak(["错误句。","后面还有一句。"],cfg);
    queue[0].onerror?.({error:"synthesis-failed"} as SpeechSynthesisErrorEvent);
    expect(queue).toHaveLength(1);
    expect(player.onError).toHaveBeenCalledOnce();
    expect(player.onEnd).not.toHaveBeenCalled();
    player.stop();
  });

  it("finishes once when native playback ends without an onend event", () => {
    vi.useFakeTimers();
    const queue: SpeechSynthesisUtterance[] = [];
    const synth = {speaking:true, pending:false, getVoices:()=>[], cancel:vi.fn(), speak:(u:SpeechSynthesisUtterance)=>queue.push(u)};
    vi.stubGlobal("window", {speechSynthesis:synth});
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(readonly text:string) {} });
    const player = new BrowserTTSPlayer();
    player.onEnd = vi.fn();
    player.speak("结束。",cfg);
    queue[0].onstart?.(new Event("start") as SpeechSynthesisEvent);
    synth.speaking = false;
    vi.advanceTimersByTime(2400);
    expect(player.onEnd).toHaveBeenCalledOnce();
    queue[0].onend?.(new Event("end") as SpeechSynthesisEvent);
    expect(player.onEnd).toHaveBeenCalledOnce();
    player.stop();
  });

  it("restarts the current utterance after a long pause", () => {
    vi.useFakeTimers();
    const queue: SpeechSynthesisUtterance[]=[];
    const synth={speaking:true,getVoices:()=>[],pause:vi.fn(),resume:vi.fn(),cancel:vi.fn(),speak:(u:SpeechSynthesisUtterance)=>queue.push(u)};
    vi.stubGlobal("window",{speechSynthesis:synth});
    vi.stubGlobal("SpeechSynthesisUtterance",class {constructor(public text:string){}});
    const player=new BrowserTTSPlayer();
    player.speak(["sentence one","sentence two"],cfg);
    queue[0].onstart?.(new Event("start") as SpeechSynthesisEvent);
    player.pause(); vi.advanceTimersByTime(31_000); synth.speaking=false;
    player.resume(); vi.advanceTimersByTime(100);
    expect(queue.map(u=>u.text)).toEqual(["sentence one","sentence one"]);
    player.stop();
  });

  it("ignores old errors and starts the current page again after a silent submission", () => {
    vi.useFakeTimers();
    const queue: SpeechSynthesisUtterance[] = [];
    vi.stubGlobal("window", { speechSynthesis: {
      getVoices: () => [], cancel: vi.fn(), speak: (u: SpeechSynthesisUtterance) => queue.push(u),
    } });
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(public text: string) {} });
    const player = new BrowserTTSPlayer();
    const progress = vi.fn(), error = vi.fn();
    player.onChunkChange = progress;
    player.onError = error;
    player.speak(["old"], cfg);
    player.speak(["new"], cfg);
    const start = new Event("start") as SpeechSynthesisEvent;
    queue[0].onstart?.(start);
    queue[0].onerror?.({ error: "synthesis-failed" } as SpeechSynthesisErrorEvent);
    expect(progress).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2500);
    expect(queue.map(u => u.text)).toEqual(["old", "new", "new"]);
    queue[2].onstart?.(start);
    vi.advanceTimersByTime(5000);
    expect(progress).toHaveBeenCalledOnce();
    expect(queue).toHaveLength(3);
    player.stop();
  });
});
