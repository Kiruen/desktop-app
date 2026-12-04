import type { TTSConfig } from "@app/core/tts";
import {
  BrowserTTSPlayer,
  DashScopeTTSPlayer,
  EdgeTTSPlayer,
  OpenAICompatibleTTSPlayer,
  XiaomiTTSPlayer,
} from "@app/core/tts";

const systemPreviewPlayer = new BrowserTTSPlayer();
const edgePreviewPlayer = new EdgeTTSPlayer();
const dashscopePreviewPlayer = new DashScopeTTSPlayer();
const xiaomiPreviewPlayer = new XiaomiTTSPlayer();
const openAICompatiblePreviewPlayer = new OpenAICompatibleTTSPlayer();

export interface TTSPreviewCallbacks {
  onStateChange?: (state: "playing" | "paused" | "stopped") => void;
  onEnd?: () => void;
  onError?: (error: unknown) => void;
}

function stopPlayer(player: { stop: () => void }) {
  try {
    player.stop();
  } catch (err) {
    console.warn("[TTS] Failed to stop preview player:", err);
  }
}

export function stopTTSPreview() {
  stopPlayer(systemPreviewPlayer);
  stopPlayer(edgePreviewPlayer);
  stopPlayer(dashscopePreviewPlayer);
  stopPlayer(xiaomiPreviewPlayer);
  stopPlayer(openAICompatiblePreviewPlayer);
}

export async function previewTTSConfig(
  text: string,
  config: TTSConfig,
  callbacks: TTSPreviewCallbacks = {},
) {
  stopTTSPreview();
  const player =
    config.engine === "edge"
      ? edgePreviewPlayer
      : config.engine === "dashscope"
        ? dashscopePreviewPlayer
        : config.engine === "xiaomi"
          ? xiaomiPreviewPlayer
          : config.engine === "openai-compatible"
            ? openAICompatiblePreviewPlayer
            : systemPreviewPlayer;
  player.onStateChange = undefined;
  player.onEnd = undefined;
  if ("onError" in player) player.onError = callbacks.onError;
  try {
    const preview = Promise.resolve(player.speak(text, config));
    player.onStateChange = callbacks.onStateChange;
    player.onEnd = callbacks.onEnd;
    await preview;
  } catch (error) {
    callbacks.onError?.(error);
    console.error("[TTSPreview] Preview failed", error);
    callbacks.onStateChange?.("stopped");
  }
}
