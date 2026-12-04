/**
 * TTS Players — three engine implementations, all platform-agnostic.
 *
 * 1. BrowserTTSPlayer — SpeechSynthesis API (available in all WebViews)
 * 2. DashScopeTTSPlayer — Alibaba Cloud qwen3-tts-flash via SSE streaming
 * 3. EdgeTTSPlayer — Microsoft Neural voices via WebSocket, gapless AudioContext playback
 */

import { getPlatformService } from "../services/platform";
import {
  CLOUD_TTS_PCM_SAMPLE_RATE,
  base64ToBytes,
  buildOpenAIChatTTSMessages,
  buildTTSHttpError,
  buildXiaomiTTSMessages,
  buildXiaomiTTSUrl,
  fetchOpenAITTSAudio,
  discardTTSAudio,
  isTTSAbortError,
} from "./cloud-tts";
import { fetchEdgeTTSAudio } from "./edge-tts";
import { type ChunkBoundary, resolveCurrentChunk } from "./playback-cursor";
import { splitIntoChunks } from "./text-utils";
import { type ITTSPlayer, type TTSConfig, normalizeXiaomiTTSVoice } from "./types";

// ── Browser SpeechSynthesis ──

export class BrowserTTSPlayer implements ITTSPlayer {
  private chunks: string[] = [];
  private currentIndex = 0;
  private _speaking = false;
  private _paused = false;
  private currentUtterance: SpeechSynthesisUtterance | null = null;
  private startTimer?: ReturnType<typeof setTimeout>;
  private started = false;
  private endTimer?: ReturnType<typeof setInterval>;
  private pausedAt = 0;
  private activeConfig?: TTSConfig;

  onStateChange?: (state: "playing" | "paused" | "stopped") => void;
  onChunkChange?: (index: number, total: number) => void;
  onError?: (error: Error) => void;
  onEnd?: () => void;

  get speaking() {
    return this._speaking;
  }
  get paused() {
    return this._paused;
  }

  speak(text: string | string[], config: TTSConfig) {
    if (typeof window === "undefined" || !window.speechSynthesis) {
      const err = new Error("SpeechSynthesis not available on this platform");
      console.warn("[TTS]", err.message);
      this.onStateChange?.("stopped");
      this.onError?.(err);
      return;
    }
    this.stop();
    this.activeConfig=config;
    this.chunks = Array.isArray(text) ? text.filter(Boolean) : splitIntoChunks(text);
    this.currentIndex = 0;
    this._speaking = true;
    this._paused = false;
    this.speakChunk(config);
  }

  private resolveVoice(
    synth: SpeechSynthesis,
    text: string,
    voiceName?: string,
  ): { voice?: SpeechSynthesisVoice; lang: string } {
    const isCJK = /[\u4e00-\u9fff]/u.test(text);
    const targetLang = isCJK ? "zh-CN" : "en-US";
    const voices = synth.getVoices();
    if (voiceName) {
      const explicit = voices.find((v) => v.voiceURI === voiceName || v.name === voiceName);
      if (explicit) return { voice: explicit, lang: explicit.lang || targetLang };
    }
    const langPrefix = isCJK ? "zh" : "en";
    const matched =
      voices.find((v) => v.lang.toLowerCase().startsWith(targetLang.toLowerCase())) ??
      voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix));
    return { voice: matched, lang: matched?.lang || targetLang };
  }

  private speakChunk(config: TTSConfig, retry = false) {
    clearTimeout(this.startTimer);
    clearInterval(this.endTimer);
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    if (this.currentIndex >= this.chunks.length) {
      const onEnd = this.onEnd;
      this._speaking = false;
      this._paused = false;
      this.currentUtterance = null;
      this.chunks = [];
      this.currentIndex = 0;
      this.onStateChange?.("stopped");
      onEnd?.();
      return;
    }

    const synth = window.speechSynthesis;
    if (synth.paused) {
      synth.resume();
    }

    const chunkText = this.chunks[this.currentIndex];
    const utt = new SpeechSynthesisUtterance(chunkText);
    utt.rate = config.rate;
    utt.pitch = config.pitch;

    const { voice, lang } = this.resolveVoice(synth, chunkText, config.voiceName);
    utt.lang = lang;
    if (voice) utt.voice = voice;
    this.currentUtterance = utt;

    this.started = false;
    utt.onstart = () => {
      if (this.currentUtterance !== utt) return;
      clearTimeout(this.startTimer);
      this.started = true;
      let lastActivity = Date.now();
      let idleSince = 0;
      const limit = 10_000 + Math.ceil((chunkText.length * 750) / Math.max(0.5, config.rate));
      utt.onboundary = () => { lastActivity = Date.now(); };
      this.endTimer = setInterval(() => {
        if (this.currentUtterance !== utt) return;
        const now = Date.now();
        if (this._paused) {
          lastActivity = now;
          idleSince = 0;
          return;
        }
        if (!synth.speaking && !synth.pending) {
          if (!idleSince) idleSince = now;
          if (now - idleSince >= 1000) advance();
        } else {
          idleSince = 0;
          if (now - lastActivity > limit) {
            this.stop();
            this.onError?.(new Error("System TTS stopped reporting playback progress"));
          }
        }
      }, 400);
      if (!this._paused) this.onStateChange?.("playing");
      this.onChunkChange?.(this.currentIndex, this.chunks.length);
    };

    const advance = () => {
      if (this.currentUtterance !== utt) return;
      clearInterval(this.endTimer);
      this.currentIndex++;
      if (this._speaking && !this._paused) {
        this.speakChunk(config);
      }
    };

    utt.onend = advance;

    utt.onerror = (e) => {
      if (this.currentUtterance !== utt) return;
      clearTimeout(this.startTimer);
      clearInterval(this.endTimer);
      if (e.error === "canceled" || e.error === "interrupted") {
        if (this._paused) return;
        if (!retry && !this.started) {
          this.startTimer = setTimeout(() => {
            if (this.currentUtterance === utt && !this._paused) this.speakChunk(config, true);
          }, 80);
          return;
        }
        this.stop();
        this.onError?.(new Error("System TTS playback interrupted"));
        return;
      }
      console.error("[TTS] SpeechSynthesis error:", e.error);
      this.stop();
      this.onError?.(new Error(`System TTS error: ${e.error}`));
    };
    this.startTimer = setTimeout(() => {
      if (this.currentUtterance !== utt || this.started || this._paused) return;
      this.currentUtterance = null;
      synth.cancel();
      if (retry) {
        this.stop();
        this.onError?.(new Error("System TTS did not start"));
      } else {
        this.startTimer = setTimeout(() => {
          if (this._speaking && !this._paused) this.speakChunk(config, true);
        }, 80);
      }
    }, 2200);
    synth.speak(utt);
  }

  pause() {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    if (!this._speaking || this._paused) return;
    this.pausedAt=Date.now();
    window.speechSynthesis.pause();
    this._paused = true;
    this.onStateChange?.("paused");
  }

  resume() {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    if (!this._speaking || !this._paused) return;
    const synth=window.speechSynthesis;
    this._paused=false;
    if (this.activeConfig && (!synth.speaking || Date.now()-this.pausedAt>30000)) {
      this.currentUtterance=null;
      synth.cancel(); synth.resume(); this.speakChunk(this.activeConfig); return;
    }
    synth.resume();
    this.onStateChange?.("playing");
  }

  stop() {
    clearTimeout(this.startTimer);
    clearInterval(this.endTimer);
    this.currentUtterance = null;
    if (typeof window !== "undefined" && window.speechSynthesis) {
      const synth = window.speechSynthesis;
      if (synth.speaking || synth.pending) {
        synth.cancel();
      }
    }
    this.chunks = [];
    this.currentIndex = 0;
    this._speaking = false;
    this._paused = false;
    this.onStateChange?.("stopped");
  }
}

// ── DashScope TTS (Alibaba Cloud qwen3-tts-flash) — Real-time Streaming ──

export class DashScopeTTSPlayer implements ITTSPlayer {
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private scheduledEnd = 0;
  private _playing = false;
  private _paused = false;
  private allChunksDone = false;
  private hasAudioData = false;
  private abortController: AbortController | null = null;
  private checkEndTimer: ReturnType<typeof setInterval> | null = null;
  private pendingBytes: Uint8Array[] = [];
  private decodeTimeout: ReturnType<typeof setTimeout> | null = null;
  private chunkBoundaries: ChunkBoundary[] = [];
  private totalChunks = 0;
  private currentStreamIndex = 0;
  private boundaryRecorded = false;
  private lastNotifiedChunkIndex = -1;
  private runId = 0;

  onStateChange?: (state: "playing" | "paused" | "stopped") => void;
  onChunkChange?: (index: number, total: number) => void;
  onError?: (error: Error) => void;
  onEnd?: () => void;

  get playing() {
    return this._playing;
  }
  get paused() {
    return this._paused;
  }

  async speak(text: string | string[], config: TTSConfig) {
    this.abortController?.abort();
    this.abortController = null;
    if (this.checkEndTimer) {
      clearInterval(this.checkEndTimer);
      this.checkEndTimer = null;
    }
    if (this.decodeTimeout) {
      clearTimeout(this.decodeTimeout);
      this.decodeTimeout = null;
    }
    this.cleanupAudio();
    this.pendingBytes = [];

    const chunks = Array.isArray(text) ? text.filter(Boolean) : splitIntoChunks(text);
    const myRun = ++this.runId;
    this._playing = true;
    this._paused = false;
    this.allChunksDone = false;
    this.hasAudioData = false;
    this.totalChunks = chunks.length;
    this.chunkBoundaries = [];
    this.lastNotifiedChunkIndex = -1;

    this.audioCtx = new AudioContext();
    this.gainNode = this.audioCtx.createGain();
    this.gainNode.connect(this.audioCtx.destination);
    this.scheduledEnd = 0;

    this.checkEndTimer = setInterval(() => {
      if (!this._playing) return;
      if (this.audioCtx) {
        const current = resolveCurrentChunk(this.chunkBoundaries, this.audioCtx.currentTime);
        if (current >= 0 && current !== this.lastNotifiedChunkIndex) {
          this.lastNotifiedChunkIndex = current;
          this.onChunkChange?.(current, this.totalChunks);
        }
      }
      if (
        this.allChunksDone &&
        this.audioCtx &&
        this.pendingBytes.length === 0 &&
        !this.decodeTimeout
      ) {
        if (!this.hasAudioData) {
          this.finishPlayback();
          return;
        }
        const currentTime = this.audioCtx.currentTime;
        if (currentTime >= this.scheduledEnd - 0.05) {
          this.finishPlayback();
        }
      }
    }, 200);

    for (let i = 0; i < chunks.length; i++) {
      if (!this._playing || myRun !== this.runId) return;
      this.currentStreamIndex = i;
      this.boundaryRecorded = false;
      try {
        await this.streamChunk(chunks[i], config, i === 0, myRun);
      } catch (err) {
        if (!this._playing || myRun !== this.runId || isTTSAbortError(err)) return;
        console.error("[DashScope TTS] chunk error:", err);
      }
    }

    if (myRun !== this.runId) return;
    this.flushPendingBytes();
    this.allChunksDone = true;
  }

  private async streamChunk(
    text: string,
    config: TTSConfig,
    isFirst: boolean,
    myRun: number,
  ): Promise<void> {
    const platform = getPlatformService();
    this.abortController = new AbortController();
    this.pendingBytes = [];

    const response = await platform.fetch(
      "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.dashscopeApiKey}`,
          "X-DashScope-SSE": "enable",
        },
        body: JSON.stringify({
          model: "qwen3-tts-flash",
          input: {
            text,
            voice: config.dashscopeVoice,
          },
        }),
        signal: this.abortController.signal,
      },
    );

    if (!response.ok) {
      throw new Error(`DashScope TTS failed: ${response.status}`);
    }

    const reader = response.body?.getReader();
    if (!reader) throw new Error("No response body reader");

    const decoder = new TextDecoder();
    let buffer = "";
    let firstAudioReceived = false;

    while (true) {
      if (!this._playing || myRun !== this.runId) {
        reader.cancel();
        return;
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!this._playing || myRun !== this.runId) {
        reader.cancel();
        return;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr) continue;

        try {
          const evt = JSON.parse(jsonStr);
          const audioData = evt?.output?.audio?.data;
          if (audioData && this.audioCtx) {
            const binary = atob(audioData);
            const bytes = new Uint8Array(binary.length);
            for (let j = 0; j < binary.length; j++) {
              bytes[j] = binary.charCodeAt(j);
            }
            this.pendingBytes.push(bytes);

            if (!firstAudioReceived) {
              firstAudioReceived = true;
              if (isFirst) {
                this.onStateChange?.("playing");
              }
            }

            this.scheduleFlush();
          }
        } catch (err) {
          console.warn("[TTS] Failed to parse DashScope stream JSON:", err);
        }
      }
    }

    if (myRun !== this.runId) return;
    this.flushPendingBytes();
  }

  private scheduleFlush() {
    if (this.decodeTimeout) return;
    this.decodeTimeout = setTimeout(() => {
      this.decodeTimeout = null;
      this.flushPendingBytes();
    }, 100);
  }

  private flushPendingBytes() {
    if (this.decodeTimeout) {
      clearTimeout(this.decodeTimeout);
      this.decodeTimeout = null;
    }
    if (this.pendingBytes.length === 0 || !this.audioCtx || !this.gainNode) return;

    const totalLen = this.pendingBytes.reduce((s, c) => s + c.length, 0);
    const merged = new Uint8Array(totalLen);
    let off = 0;
    for (const chunk of this.pendingBytes) {
      merged.set(chunk, off);
      off += chunk.length;
    }
    this.pendingBytes = [];

    const PCM_SAMPLE_RATE = 24000;
    const numSamples = Math.floor(merged.length / 2);
    if (numSamples === 0) return;

    const ctx = this.audioCtx;
    const gain = this.gainNode;
    const audioBuffer = ctx.createBuffer(1, numSamples, PCM_SAMPLE_RATE);
    const channelData = audioBuffer.getChannelData(0);
    const view = new DataView(merged.buffer, merged.byteOffset, merged.byteLength);

    for (let i = 0; i < numSamples; i++) {
      const sample = view.getInt16(i * 2, true);
      channelData[i] = sample / 32768;
    }

    if (!this._playing) return;
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(gain);

    const startAt = Math.max(ctx.currentTime, this.scheduledEnd);
    source.start(startAt);
    this.scheduledEnd = startAt + audioBuffer.duration;
    this.hasAudioData = true;

    if (!this.boundaryRecorded) {
      this.chunkBoundaries.push({ index: this.currentStreamIndex, startAt });
      this.boundaryRecorded = true;
    }
  }

  private finishPlayback() {
    if (this.checkEndTimer) {
      clearInterval(this.checkEndTimer);
      this.checkEndTimer = null;
    }
    const onEnd = this.onEnd;
    this.cleanupAudio();
    this._playing = false;
    this._paused = false;
    this.onStateChange?.("stopped");
    onEnd?.();
  }

  pause() {
    if (!this._playing || this._paused) return;
    this.audioCtx?.suspend();
    this._paused = true;
    this.onStateChange?.("paused");
  }

  resume() {
    if (!this._playing || !this._paused) return;
    this.audioCtx?.resume();
    this._paused = false;
    this.onStateChange?.("playing");
  }

  stop() {
    this.abortController?.abort();
    this.abortController = null;
    if (this.checkEndTimer) {
      clearInterval(this.checkEndTimer);
      this.checkEndTimer = null;
    }
    if (this.decodeTimeout) {
      clearTimeout(this.decodeTimeout);
      this.decodeTimeout = null;
    }
    this.cleanupAudio();
    this.pendingBytes = [];
    this.allChunksDone = false;
    this.hasAudioData = false;
    this.chunkBoundaries = [];
    this.lastNotifiedChunkIndex = -1;
    this.boundaryRecorded = false;
    this._playing = false;
    this._paused = false;
    this.onStateChange?.("stopped");
  }

  private cleanupAudio() {
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.gainNode = null;
    this.scheduledEnd = 0;
  }
}

// ── Generic cloud PCM streaming player ──

abstract class PCMStreamingTTSPlayer implements ITTSPlayer {
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private scheduledEnd = 0;
  private _playing = false;
  private _paused = false;
  private allChunksDone = false;
  private hasAudioData = false;
  private abortController: AbortController | null = null;
  private checkEndTimer: ReturnType<typeof setInterval> | null = null;
  private pendingBytes: Uint8Array[] = [];
  private decodeTimeout: ReturnType<typeof setTimeout> | null = null;
  private chunkBoundaries: ChunkBoundary[] = [];
  private totalChunks = 0;
  private currentStreamIndex = 0;
  private boundaryRecorded = false;
  private lastNotifiedChunkIndex = -1;
  private runId = 0;

  onStateChange?: (state: "playing" | "paused" | "stopped") => void;
  onChunkChange?: (index: number, total: number) => void;
  onError?: (error: Error) => void;
  onEnd?: () => void;

  get paused() {
    return this._paused;
  }

  protected abstract engineName: string;

  protected abstract streamChunkAudio(
    text: string,
    config: TTSConfig,
    signal: AbortSignal,
    onAudio: (bytes: Uint8Array) => void,
  ): Promise<void>;

  async speak(text: string | string[], config: TTSConfig) {
    this.stop();

    const chunks = Array.isArray(text) ? text.filter(Boolean) : splitIntoChunks(text);
    const myRun = ++this.runId;
    this._playing = true;
    this._paused = false;
    this.allChunksDone = false;
    this.hasAudioData = false;
    this.totalChunks = chunks.length;
    this.chunkBoundaries = [];
    this.lastNotifiedChunkIndex = -1;

    this.audioCtx = new AudioContext();
    this.gainNode = this.audioCtx.createGain();
    this.gainNode.connect(this.audioCtx.destination);
    this.scheduledEnd = 0;

    this.checkEndTimer = setInterval(() => {
      if (!this._playing) return;
      if (this.audioCtx) {
        const current = resolveCurrentChunk(this.chunkBoundaries, this.audioCtx.currentTime);
        if (current >= 0 && current !== this.lastNotifiedChunkIndex) {
          this.lastNotifiedChunkIndex = current;
          this.onChunkChange?.(current, this.totalChunks);
        }
      }
      if (
        this.allChunksDone &&
        this.audioCtx &&
        this.pendingBytes.length === 0 &&
        !this.decodeTimeout
      ) {
        if (!this.hasAudioData) {
          this.finishPlayback();
          return;
        }
        if (this.audioCtx.currentTime >= this.scheduledEnd - 0.05) {
          this.finishPlayback();
        }
      }
    }, 200);

    for (let i = 0; i < chunks.length; i++) {
      if (!this._playing || myRun !== this.runId) return;
      this.currentStreamIndex = i;
      this.boundaryRecorded = false;
      this.pendingBytes = [];
      this.abortController = new AbortController();
      let firstAudioReceived = false;
      try {
        await this.streamChunkAudio(chunks[i], config, this.abortController.signal, (bytes) => {
          if (!this._playing || myRun !== this.runId || !this.audioCtx) return;
          this.pendingBytes.push(bytes);
          if (!firstAudioReceived) {
            firstAudioReceived = true;
            if (i === 0) this.onStateChange?.("playing");
          }
          this.scheduleFlush();
        });
      } catch (err) {
        if (!this._playing || myRun !== this.runId || isTTSAbortError(err)) return;
        console.error(`[${this.engineName} TTS] chunk error:`, err);
        this.stop();
        return;
      }
      if (myRun !== this.runId) return;
      this.flushPendingBytes();
    }

    if (myRun !== this.runId) return;
    this.allChunksDone = true;
  }

  private scheduleFlush() {
    if (this.decodeTimeout) return;
    this.decodeTimeout = setTimeout(() => {
      this.decodeTimeout = null;
      this.flushPendingBytes();
    }, 100);
  }

  private flushPendingBytes() {
    if (this.decodeTimeout) {
      clearTimeout(this.decodeTimeout);
      this.decodeTimeout = null;
    }
    if (this.pendingBytes.length === 0 || !this.audioCtx || !this.gainNode) return;

    const totalLen = this.pendingBytes.reduce((sum, chunk) => sum + chunk.length, 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const chunk of this.pendingBytes) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    this.pendingBytes = [];

    const numSamples = Math.floor(merged.length / 2);
    if (numSamples === 0) return;

    const ctx = this.audioCtx;
    const gain = this.gainNode;
    const audioBuffer = ctx.createBuffer(1, numSamples, CLOUD_TTS_PCM_SAMPLE_RATE);
    const channelData = audioBuffer.getChannelData(0);
    const view = new DataView(merged.buffer, merged.byteOffset, merged.byteLength);

    for (let i = 0; i < numSamples; i++) {
      channelData[i] = view.getInt16(i * 2, true) / 32768;
    }

    if (!this._playing) return;
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(gain);

    const startAt = Math.max(ctx.currentTime, this.scheduledEnd);
    source.start(startAt);
    this.scheduledEnd = startAt + audioBuffer.duration;
    this.hasAudioData = true;

    if (!this.boundaryRecorded) {
      this.chunkBoundaries.push({ index: this.currentStreamIndex, startAt });
      this.boundaryRecorded = true;
    }
  }

  private finishPlayback() {
    if (this.checkEndTimer) {
      clearInterval(this.checkEndTimer);
      this.checkEndTimer = null;
    }
    const onEnd = this.onEnd;
    this.cleanupAudio();
    this._playing = false;
    this._paused = false;
    this.onStateChange?.("stopped");
    onEnd?.();
  }

  pause() {
    if (!this._playing || this._paused) return;
    this.audioCtx?.suspend();
    this._paused = true;
    this.onStateChange?.("paused");
  }

  resume() {
    if (!this._playing || !this._paused) return;
    this.audioCtx?.resume();
    this._paused = false;
    this.onStateChange?.("playing");
  }

  stop() {
    this.runId += 1;
    this.abortController?.abort();
    this.abortController = null;
    if (this.checkEndTimer) {
      clearInterval(this.checkEndTimer);
      this.checkEndTimer = null;
    }
    if (this.decodeTimeout) {
      clearTimeout(this.decodeTimeout);
      this.decodeTimeout = null;
    }
    this.cleanupAudio();
    this.pendingBytes = [];
    this.allChunksDone = false;
    this.hasAudioData = false;
    this.chunkBoundaries = [];
    this.lastNotifiedChunkIndex = -1;
    this.boundaryRecorded = false;
    this._playing = false;
    this._paused = false;
    this.onStateChange?.("stopped");
  }

  private cleanupAudio() {
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.gainNode = null;
    this.scheduledEnd = 0;
  }
}

async function readChatAudioSSE(
  response: Response,
  onAudio: (bytes: Uint8Array) => void,
): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No response body reader");

  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr || jsonStr === "[DONE]") continue;
      try {
        const evt = JSON.parse(jsonStr);
        const audioData = evt?.choices?.[0]?.delta?.audio?.data;
        if (audioData) onAudio(base64ToBytes(audioData));
      } catch (err) {
        console.warn("[TTS] Failed to parse chat audio stream JSON:", err);
      }
    }
  }
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export class XiaomiTTSPlayer extends PCMStreamingTTSPlayer {
  protected engineName = "Xiaomi MiMo";

  protected async streamChunkAudio(
    text: string,
    config: TTSConfig,
    signal: AbortSignal,
    onAudio: (bytes: Uint8Array) => void,
  ): Promise<void> {
    if (!config.xiaomiApiKey) throw new Error("Xiaomi MiMo API key is required");

    const platform = getPlatformService();
    const response = await platform.fetch(buildXiaomiTTSUrl(config), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-key": config.xiaomiApiKey,
      },
      body: JSON.stringify({
        model: "mimo-v2.5-tts",
        messages: buildXiaomiTTSMessages(text, config),
        audio: {
          format: "pcm16",
          voice: normalizeXiaomiTTSVoice(config.xiaomiVoice),
        },
        stream: true,
      }),
      signal,
    });

    if (!response.ok) throw await buildTTSHttpError("Xiaomi MiMo TTS", response);
    await readChatAudioSSE(response, onAudio);
  }
}

function containsAudio(buffer: AudioBuffer): boolean {
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) {
      if (Math.abs(samples[i]) > 0.00001) return true;
    }
  }
  return false;
}

function untilStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

class BufferedAudioTTSPlayer implements ITTSPlayer {
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private scheduledEnd = 0;
  private _playing = false;
  private _paused = false;
  private allChunksDone = false;
  private hasAudioData = false;
  private abortController: AbortController | null = null;
  private checkEndTimer: ReturnType<typeof setInterval> | null = null;
  private chunkBoundaries: ChunkBoundary[] = [];
  private lastNotifiedChunkIndex = -1;
  private totalChunks = 0;
  private runId = 0;
  private clock = 0;
  private lastAdvance = 0;
  private recovering = false;
  private audible = false;
  private deadline = 0;
  private waitingFor = "";
  private pending: { index: number; phase: "synthesizing" | "decoding"; error?: Error } | null = null;
  private reportedWait = "";

  onPreparation?: ITTSPlayer["onPreparation"];

  onStateChange?: (state: "playing" | "paused" | "stopped") => void;
  onChunkChange?: (index: number, total: number) => void;
  onError?: ITTSPlayer["onError"];
  onEnd?: () => void;

  constructor(private fetchAudio: (text: string, config: TTSConfig, signal?: AbortSignal) => Promise<Uint8Array>) {}

  get paused() {
    return this._paused;
  }

  async speak(text: string | string[], config: TTSConfig) {
    this.stop();
    const chunks = Array.isArray(text) ? text.filter(Boolean) : splitIntoChunks(text);
    const myRun = ++this.runId;
    this._playing = true;
    this._paused = false;
    this.allChunksDone = false;
    this.hasAudioData = false;
    this.totalChunks = chunks.length;
    this.chunkBoundaries = [];
    this.lastNotifiedChunkIndex = -1;

    this.audioCtx = new AudioContext();
    this.gainNode = this.audioCtx.createGain();
    this.gainNode.connect(this.audioCtx.destination);
    this.scheduledEnd = 0;

    this.audible = false;
    this.recovering = false;
    this.clock = this.audioCtx.currentTime;
    this.lastAdvance = Date.now();
    this.checkEndTimer = setInterval(() => this.checkPlayback(myRun), 100);
    this.wakeAudioContext(myRun);

    for (let i = 0; i < chunks.length; i++) {
      if (!this._playing || myRun !== this.runId) return;
      this.abortController = new AbortController();
      const signal = this.abortController.signal;
      let clipBytes: Uint8Array | undefined;
      try {
        this.waitingFor = "Speech synthesis timed out";
        this.deadline = Date.now() + 45_000;
        this.pending = { index: i, phase: "synthesizing" };
        this.reportWaitIfDrained();
        const bytes = await untilStopped(this.fetchAudio(chunks[i], config, signal), signal);
        if (!this._playing || myRun !== this.runId || !this.audioCtx || !this.gainNode) return;
        clipBytes = bytes;
        this.waitingFor = "Audio decoding timed out";
        this.deadline = Date.now() + 8_000;
        this.pending = { index: i, phase: "decoding" };
        this.reportWaitIfDrained();
        const audioBuffer = await untilStopped(this.audioCtx.decodeAudioData(bytesToArrayBuffer(bytes)), signal);
        if (!this._playing || myRun !== this.runId || !this.audioCtx || !this.gainNode) return;
        const source = this.audioCtx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(this.gainNode);
        const startAt = Math.max(this.audioCtx.currentTime, this.scheduledEnd);
        if (!Number.isFinite(audioBuffer.duration) || audioBuffer.duration <= 0) {
          throw new Error("Speech service returned an empty audio clip");
        }
        if (!containsAudio(audioBuffer)) throw new Error("Speech service returned a silent audio clip");
        clipBytes = undefined;
        source.start(startAt);
        this.deadline = 0;
        this.pending = null;
        this.reportedWait = "";
        if (!this.hasQueuedAudio()) {
          this.audible = false;
          this.clock = this.audioCtx.currentTime;
          this.lastAdvance = Date.now();
          this.onPreparation?.("starting", i);
        }
        this.scheduledEnd = startAt + audioBuffer.duration;
        this.hasAudioData = true;
        this.chunkBoundaries.push({ index: i, startAt });

      } catch (err) {
        if (!this._playing || myRun !== this.runId) return;
        if (clipBytes) discardTTSAudio(clipBytes);
        this.deadline = 0;
        const error = err instanceof Error ? err : new Error(String(err));
        this.pending = { index: i, phase: this.pending?.phase ?? "synthesizing", error };
        this.reportWaitIfDrained();
        return;
      }
    }

    if (myRun !== this.runId) return;
    this.allChunksDone = true;
  }

  private hasQueuedAudio(): boolean {
    const ctx = this.audioCtx;
    return !!ctx && this.hasAudioData && ctx.currentTime < this.scheduledEnd + (ctx.outputLatency || 0);
  }

  private reportWaitIfDrained(): boolean {
    const pending = this.pending;
    if (!pending || this.hasQueuedAudio() || this._paused) return false;
    this.audible = false;
    if (pending.error) {
      this.failPlayback(pending.error.message, pending.index);
    } else {
      const key = pending.index + "/" + pending.phase;
      if (this.reportedWait !== key) {
        this.reportedWait = key;
        this.onPreparation?.(pending.phase, pending.index);
      }
    }
    return true;
  }

  private wakeAudioContext(run: number) {
    const ctx = this.audioCtx;
    if (!ctx || ctx.state === "running" || ctx.state === "closed" || this.recovering) return;
    this.recovering = true;
    // Issue resume in the initiating event; a media policy or an interrupted
    // device may leave this promise pending indefinitely.
    void ctx.resume().catch(error => {
      if (run === this.runId && !this._paused) this.failPlayback(String(error));
    }).finally(() => {
      if (run === this.runId) this.recovering = false;
    });
  }

  private checkPlayback(run: number) {
    const ctx = this.audioCtx;
    if (!ctx || run !== this.runId || !this._playing) return;
    const now = Date.now();
    if (this.deadline && now >= this.deadline) {
      this.deadline = 0;
      this.abortController?.abort(new Error(this.waitingFor));
      return;
    }
    if (this._paused) return;
    if (ctx.state === "closed") {
      this.failPlayback("Audio output was closed");
      return;
    }
    if (this.reportWaitIfDrained()) return;
    if (!this.hasAudioData) {
      if (this.allChunksDone) this.finishPlayback();
      return;
    }
    const currentTime = ctx.currentTime;
    if (currentTime > this.clock && ctx.state === "running") {
      this.clock = currentTime;
      this.lastAdvance = now;
      if (!this.audible) {
        this.audible = true;
        this.onStateChange?.("playing");
        if (run !== this.runId) return;
      }
      const index = resolveCurrentChunk(this.chunkBoundaries, currentTime);
      if (index >= 0 && index !== this.lastNotifiedChunkIndex) {
        this.lastNotifiedChunkIndex = index;
        this.onChunkChange?.(index, this.totalChunks);
        if (run !== this.runId) return;
      }
    } else if (now - this.lastAdvance >= 5_000) {
      this.failPlayback("Audio output clock is stalled. Check the output device and retry playback.");
      return;
    } else if (ctx.state !== "running") {
      if (this.audible) {
        this.audible = false;
        this.onPreparation?.("starting");
      }
      this.wakeAudioContext(run);
    }
    if (this.allChunksDone && currentTime >= this.scheduledEnd + (ctx.outputLatency || 0)) {
      this.finishPlayback();
    }
  }

  private failPlayback(message: string, index = Math.max(0, this.lastNotifiedChunkIndex)) {
    const notify = this.onError;
    this.stop();
    notify?.(new Error(message), index);
  }

  private finishPlayback() {
    if (this.checkEndTimer) {
      clearInterval(this.checkEndTimer);
      this.checkEndTimer = null;
    }
    const onEnd = this.onEnd;
    this.cleanupAudio();
    this._playing = false;
    this._paused = false;
    this.onStateChange?.("stopped");
    onEnd?.();
  }

  pause() {
    if (!this._playing || this._paused) return;
    void this.audioCtx?.suspend().catch(() => {});
    this._paused = true;
    this.onStateChange?.("paused");
  }

  resume() {
    if (!this._playing || !this._paused) return;
    this._paused = false;
    this.audible = false;
    this.lastAdvance = Date.now();
    this.onPreparation?.(this.hasAudioData ? "starting" : "synthesizing");
    this.wakeAudioContext(this.runId);
  }

  stop() {
    this.runId += 1;
    this.deadline = 0;
    this.pending = null;
    this.reportedWait = "";
    this.recovering = false;
    this.abortController?.abort();
    this.abortController = null;
    if (this.checkEndTimer) {
      clearInterval(this.checkEndTimer);
      this.checkEndTimer = null;
    }
    this.cleanupAudio();
    this._playing = false;
    this._paused = false;
    this.allChunksDone = false;
    this.hasAudioData = false;
    this.chunkBoundaries = [];
    this.lastNotifiedChunkIndex = -1;
    this.onStateChange?.("stopped");
  }

  private cleanupAudio() {
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.gainNode = null;
    this.scheduledEnd = 0;
  }
}

export class OpenAICompatibleTTSPlayer implements ITTSPlayer {
  private pcmPlayer = new (class extends PCMStreamingTTSPlayer {
    protected engineName = "OpenAI-compatible";

    protected async streamChunkAudio(
      text: string,
      config: TTSConfig,
      signal: AbortSignal,
      onAudio: (bytes: Uint8Array) => void,
    ): Promise<void> {
      if (!config.openaiTtsApiKey) throw new Error("OpenAI-compatible TTS API key is required");
      const baseUrl = config.openaiTtsBaseUrl.replace(/\/+$/u, "");
      const platform = getPlatformService();
      const response = await platform.fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.openaiTtsApiKey}`,
        },
        body: JSON.stringify({
          model: config.openaiTtsModel,
          messages: buildOpenAIChatTTSMessages(text, config),
          audio: {
            format: "pcm16",
            voice: config.openaiTtsVoice,
          },
          stream: true,
        }),
        signal,
      });
      if (!response.ok) {
        throw new Error(`OpenAI-compatible chat TTS failed: ${response.status}`);
      }
      await readChatAudioSSE(response, onAudio);
    }
  })();

  private bufferedPlayer = new BufferedAudioTTSPlayer(fetchOpenAITTSAudio);
  private activePlayer: ITTSPlayer = this.bufferedPlayer;

  onPreparation?: ITTSPlayer["onPreparation"];
  onStateChange?: (state: "playing" | "paused" | "stopped") => void;
  onChunkChange?: (index: number, total: number) => void;
  onError?: ITTSPlayer["onError"];
  onEnd?: () => void;

  get paused() {
    return this.activePlayer.paused;
  }

  async speak(text: string | string[], config: TTSConfig) {
    this.activePlayer =
      config.openaiTtsEndpoint === "chat-completions" && config.openaiTtsFormat === "pcm16"
        ? this.pcmPlayer
        : this.bufferedPlayer;
    this.activePlayer.onPreparation = (phase, index) => this.onPreparation?.(phase, index);
    this.activePlayer.onStateChange = (state) => this.onStateChange?.(state);
    this.activePlayer.onError = (error, index) => this.onError?.(error, index);
    this.activePlayer.onChunkChange = (index, total) => this.onChunkChange?.(index, total);
    this.activePlayer.onEnd = () => this.onEnd?.();
    return this.activePlayer.speak(text, config);
  }

  pause() {
    this.activePlayer.pause();
  }

  resume() {
    this.activePlayer.resume();
  }

  stop() {
    this.pcmPlayer.stop();
    this.bufferedPlayer.stop();
  }
}

// ── Edge TTS (Microsoft Neural voices — free, high quality) ──

export class EdgeTTSPlayer implements ITTSPlayer {
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private scheduledEnd = 0;
  private chunks: string[] = [];
  private _playing = false;
  private _paused = false;
  private hasAudioData = false;
  private playingNotified = false;
  private checkEndTimer: ReturnType<typeof setInterval> | null = null;
  private allChunksDone = false;
  private fetchBuffer = new Map<number, Promise<ArrayBuffer>>();
  private producerIndex = 0;
  private producerWake: (() => void) | null = null;
  private chunkStartTimers = new Set<ReturnType<typeof setTimeout>>();
  private activeSources = new Set<AudioBufferSourceNode>();
  private pausedAt = 0; // Date.now() when suspended (wall-clock ms)
  /** Monotonic per-run token, bumped on every speak() to invalidate the previous
   *  run's in-flight async continuations (mirrors DashScopeTTSPlayer). */
  private runId = 0;
  private static readonly BUFFER_SIZE = 4;

  onStateChange?: (state: "playing" | "paused" | "stopped") => void;
  onChunkChange?: (index: number, total: number) => void;
  onError?: (error: Error) => void;
  onEnd?: () => void;

  get playing() {
    return this._playing;
  }
  get paused() {
    return this._paused;
  }

  /** Clear the producer's wake resolver. Extracted into a method so callers'
   *  control-flow analysis keeps producerWake's declared (() => void) | null
   *  type — runProducer reassigns it across an un-awaited call TS can't track. */
  private resetProducerWake() {
    this.producerWake = null;
  }

  async speak(text: string | string[], config: TTSConfig) {
    // Invalidate any in-flight run immediately: its captured myRun no longer
    // equals this.runId, so every continuation/timer below bails on its guard.
    const myRun = ++this.runId;
    this.cleanupAudio();
    this.fetchBuffer.clear();
    this.producerWake?.();
    this.resetProducerWake();
    if (this.checkEndTimer) {
      clearInterval(this.checkEndTimer);
      this.checkEndTimer = null;
    }

    this.chunks = Array.isArray(text) ? text.filter(Boolean) : splitIntoChunks(text, 800);
    this._playing = true;
    this._paused = false;
    this.allChunksDone = false;
    this.hasAudioData = false;
    this.playingNotified = false;
    this.pausedAt = 0;

    this.audioCtx = new AudioContext();
    this.gainNode = this.audioCtx.createGain();
    this.gainNode.connect(this.audioCtx.destination);
    this.scheduledEnd = 0;

    if (this.audioCtx.state === "suspended") {
      // 重入下（同步 stop()+speak()）后继 run 可能在此 await 期间 close 掉本 ctx，
      // 使 resume() reject；吞掉它——下方的 myRun !== this.runId 守卫本就会丢弃本 run。
      await this.audioCtx.resume().catch(() => {});
    }
    // A newer run may have superseded us during the resume() await.
    if (myRun !== this.runId) return;

    this.checkEndTimer = setInterval(() => {
      if (myRun !== this.runId) return;
      if (!this._playing || this._paused) return;
      // Also guard against the AudioContext being auto-suspended by the OS
      // (e.g. iOS background / lock-screen) without us explicitly pausing.
      if (this.audioCtx?.state === "suspended") return;
      if (this.allChunksDone && this.audioCtx) {
        if (!this.hasAudioData) {
          this.finishPlayback();
          return;
        }
        const currentTime = this.audioCtx.currentTime;
        if (currentTime >= this.scheduledEnd - 0.05) {
          this.finishPlayback();
        }
      }
    }, 200);

    const voice = config.edgeVoice || "zh-CN-XiaoxiaoNeural";
    const lang = voice.split("-").slice(0, 2).join("-");
    const base = { voice, lang, rate: config.rate, pitch: config.pitch };

    this.producerIndex = 0;
    this.fetchBuffer.clear();

    this.runProducer(base, myRun);

    const prewarmCount = Math.min(EdgeTTSPlayer.BUFFER_SIZE, this.chunks.length);
    for (let p = 0; p < prewarmCount; p++) {
      if (this.fetchBuffer.has(p)) continue;
      if (!this._playing || myRun !== this.runId) return;
      const promise = fetchEdgeTTSAudio({ text: this.chunks[p], ...base });
      promise.catch(() => {});
      this.fetchBuffer.set(p, promise);
      this.producerIndex = p + 1;
    }

    let lastChunkError: Error | null = null;
    for (let i = 0; i < this.chunks.length; i++) {
      if (!this._playing || myRun !== this.runId) return;
      try {
        const audioData = await this.waitForChunk(i, myRun);
        if (!this._playing || myRun !== this.runId) return;
        await this.decodeAndSchedule(audioData, i, myRun);
        // Old run resuming here must not delete/wake the new run's buffer.
        if (!this._playing || myRun !== this.runId) return;
      } catch (err) {
        if (myRun !== this.runId) return;
        if ((err as Error)?.message === "aborted") return;
        lastChunkError = err instanceof Error ? err : new Error(String(err));
        console.error("[Edge TTS] chunk error:", err);
      }

      this.fetchBuffer.delete(i);
      this.producerWake?.();
    }

    if (myRun !== this.runId) return;
    if (!this.hasAudioData && lastChunkError) {
      this.failPlayback(lastChunkError);
      return;
    }
    this.allChunksDone = true;
  }

  private failPlayback(error: Error) {
    if (this.checkEndTimer) {
      clearInterval(this.checkEndTimer);
      this.checkEndTimer = null;
    }
    const onError = this.onError;
    this.cleanupAudio();
    this.fetchBuffer.clear();
    this.producerWake?.();
    this.producerWake = null;
    this.chunks = [];
    this._playing = false;
    this._paused = false;
    this.onStateChange?.("stopped");
    onError?.(error);
  }

  private async runProducer(
    base: { voice: string; lang: string; rate: number; pitch: number },
    myRun: number,
  ) {
    while (this.producerIndex < this.chunks.length) {
      if (!this._playing || myRun !== this.runId) return;

      while (this.fetchBuffer.size >= EdgeTTSPlayer.BUFFER_SIZE) {
        if (!this._playing || myRun !== this.runId) return;
        await new Promise<void>((resolve) => {
          this.producerWake = resolve;
        });
        // Old producer resuming here must not clobber the new run's producerWake.
        if (myRun !== this.runId) return;
        this.producerWake = null;
      }

      if (!this._playing || myRun !== this.runId) return;

      const idx = this.producerIndex++;
      const promise = fetchEdgeTTSAudio({ text: this.chunks[idx], ...base });
      promise.catch(() => {});
      this.fetchBuffer.set(idx, promise);
    }
  }

  private async waitForChunk(index: number, myRun: number): Promise<ArrayBuffer> {
    while (!this.fetchBuffer.has(index)) {
      if (!this._playing || myRun !== this.runId) {
        throw new Error("aborted");
      }
      await new Promise<void>((r) => setTimeout(r, 50));
    }
    const chunk = this.fetchBuffer.get(index);
    if (!chunk) throw new Error("aborted");
    return chunk;
  }

  private async decodeAndSchedule(
    mp3Data: ArrayBuffer,
    index: number,
    myRun: number,
  ): Promise<void> {
    const ctx = this.audioCtx;
    const gain = this.gainNode;
    if (!ctx || !gain || !this._playing || myRun !== this.runId) return;

    const audioBuffer = await ctx.decodeAudioData(mp3Data.slice(0));
    // Bail if superseded, or if a new run swapped in a different AudioContext —
    // never schedule into a ctx that isn't this run's.
    if (!this._playing || myRun !== this.runId || this.audioCtx !== ctx || !this.gainNode) return;

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(gain);
    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
    };

    const startAt = Math.max(ctx.currentTime, this.scheduledEnd);
    const notifyChunkStart = () => {
      if (!this._playing || myRun !== this.runId) return;
      this.onChunkChange?.(index, this.chunks.length);
    };
    const startDelayMs = Math.max(0, (startAt - ctx.currentTime) * 1000);
    if (startDelayMs <= 16) {
      notifyChunkStart();
    } else {
      const timer = setTimeout(() => {
        this.chunkStartTimers.delete(timer);
        notifyChunkStart();
      }, startDelayMs);
      this.chunkStartTimers.add(timer);
    }
    source.start(startAt);
    this.scheduledEnd = startAt + audioBuffer.duration;
    this.hasAudioData = true;

    if (!this.playingNotified) {
      this.playingNotified = true;
      this.onStateChange?.("playing");
    }
  }

  private finishPlayback() {
    if (this.checkEndTimer) {
      clearInterval(this.checkEndTimer);
      this.checkEndTimer = null;
    }
    const onEnd = this.onEnd;
    this.cleanupAudio();
    this.fetchBuffer.clear();
    this.producerWake?.();
    this.chunks = [];
    this._playing = false;
    this._paused = false;
    this.onStateChange?.("stopped");
    onEnd?.();
  }

  pause() {
    if (!this._playing || this._paused) return;
    this.pausedAt = Date.now();
    this.audioCtx?.suspend();
    for (const timer of this.chunkStartTimers) clearTimeout(timer);
    this.chunkStartTimers.clear();
    this._paused = true;
    this.onStateChange?.("paused");
  }

  resume() {
    if (!this._playing || !this._paused) return;
    // audioCtx.currentTime is frozen while suspended; shift scheduledEnd forward
    // by however long we were paused (wall-clock) so checkEndTimer doesn't fire early.
    if (this.pausedAt > 0) {
      const pausedSeconds = (Date.now() - this.pausedAt) / 1000;
      this.scheduledEnd += pausedSeconds;
    }
    this.pausedAt = 0;
    this.audioCtx?.resume();
    this._paused = false;
    this.onStateChange?.("playing");
  }

  stop() {
    this.runId += 1;
    if (this.checkEndTimer) {
      clearInterval(this.checkEndTimer);
      this.checkEndTimer = null;
    }
    this.cleanupAudio();
    this.fetchBuffer.clear();
    this.producerWake?.();
    this.producerWake = null;
    this.chunks = [];
    this._playing = false;
    this._paused = false;
    this.onStateChange?.("stopped");
  }

  private cleanupAudio() {
    for (const timer of this.chunkStartTimers) clearTimeout(timer);
    this.chunkStartTimers.clear();
    for (const source of this.activeSources) {
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
      try {
        source.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    this.activeSources.clear();
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.gainNode = null;
    this.scheduledEnd = 0;
  }
}
