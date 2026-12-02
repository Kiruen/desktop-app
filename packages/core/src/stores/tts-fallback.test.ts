import { afterEach, describe, expect, it, vi } from "vitest";
import type { ITTSPlayer, TTSConfig } from "../tts/types";
import { setTTSPlayerFactories, useTTSStore } from "./tts-store";

describe("useTTSStore Edge -> System fallback", () => {
  afterEach(() => {
    useTTSStore.getState().stop();
    setTTSPlayerFactories({});
  });

  it("automatically falls back to System Voice when Edge TTS fails with 403", async () => {
    const edgeSpeak = vi.fn();
    const systemSpeak = vi.fn();

    const edgePlayer: ITTSPlayer = {
      speak: (_text, _config) => {
        edgeSpeak();
        edgePlayer.onError?.(new Error("Edge TTS WebSocket error: 403 Forbidden"));
      },
      pause: vi.fn(),
      resume: vi.fn(),
      stop: vi.fn(),
    };

    const systemPlayer: ITTSPlayer = {
      speak: (text, config: TTSConfig) => {
        systemSpeak(text, config.engine);
        systemPlayer.onStateChange?.("playing");
        systemPlayer.onChunkChange?.(0, Array.isArray(text) ? text.length : 1);
      },
      pause: vi.fn(),
      resume: vi.fn(),
      stop: vi.fn(),
    };

    setTTSPlayerFactories({
      createEdgeTTS: () => edgePlayer,
      createSystemTTS: () => systemPlayer,
    });

    useTTSStore.getState().updateConfig({ engine: "edge", activeProfileId: "edge-default" });
    useTTSStore.getState().play(["第一句故事内容。"]);

    expect(edgeSpeak).toHaveBeenCalledTimes(1);
    expect(systemSpeak).toHaveBeenCalledTimes(1);
    expect(systemSpeak).toHaveBeenCalledWith(["第一句故事内容。"], "system");
    expect(useTTSStore.getState().config.engine).toBe("system");
    expect(useTTSStore.getState().playState).toBe("playing");
    expect(useTTSStore.getState().lastError).toContain("403 Forbidden");
  });
});
