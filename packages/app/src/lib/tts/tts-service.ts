/**
 * TTS Service — Thin adapter layer.
 * All core TTS logic lives in @app/core/tts.
 * This file re-exports everything for backward compatibility.
 */

// Re-export all types, constants, and players from core
export type { TTSEngine, TTSConfig, ITTSPlayer } from "@app/core/tts";
export {
  DEFAULT_TTS_CONFIG,
  TTS_PROVIDER_DEFINITIONS,
  XIAOMI_TTS_VOICES,
  DASHSCOPE_VOICES,
  splitIntoChunks,
  BrowserTTSPlayer,
  DashScopeTTSPlayer,
  EdgeTTSPlayer,
  OpenAICompatibleTTSPlayer,
  XiaomiTTSPlayer,
  EDGE_TTS_VOICES,
} from "@app/core/tts";
export type { EdgeTTSVoice } from "@app/core/tts";

// Singleton instances (kept at app level for lifecycle management)
import {
  BrowserTTSPlayer,
  DashScopeTTSPlayer,
  EdgeTTSPlayer,
  OpenAICompatibleTTSPlayer,
  XiaomiTTSPlayer,
} from "@app/core/tts";

export const systemTTS = new BrowserTTSPlayer();
export const browserTTS = systemTTS;
export const edgeTTS = new EdgeTTSPlayer();
export const dashscopeTTS = new DashScopeTTSPlayer();
export const xiaomiTTS = new XiaomiTTSPlayer();
export const openAICompatibleTTS = new OpenAICompatibleTTSPlayer();

/** Get available system SpeechSynthesis voices */
export function getSystemVoices(): SpeechSynthesisVoice[] {
  if (!("speechSynthesis" in window)) return [];
  return window.speechSynthesis.getVoices();
}

export const getBrowserVoices = getSystemVoices;
