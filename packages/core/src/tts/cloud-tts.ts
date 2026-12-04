import { getPlatformService } from "../services/platform";
import {
  DEFAULT_XIAOMI_TTS_BASE_URL,
  normalizeXiaomiTTSVoice,
  type TTSConfig,
} from "./types";

export const CLOUD_TTS_PCM_SAMPLE_RATE = 24000;

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function joinUrl(baseUrl: string, path: string): string {
  const normalizedBase = baseUrl.replace(/\/+$/u, "");
  const normalizedPath = path.replace(/^\/+/u, "");
  return `${normalizedBase}/${normalizedPath}`;
}

function openAIHeaders(apiKey: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };
}

export async function buildTTSHttpError(label: string, response: Response): Promise<Error> {
  let detail = "";
  try {
    detail = (await response.text()).trim();
  } catch {}
  const suffix = detail ? ` — ${detail.slice(0, 500)}` : "";
  return new Error(`${label} failed: ${response.status}${suffix}`);
}

export function isTTSAbortError(error: unknown): boolean {
  if (!error) return false;
  const maybeError = error as { name?: unknown; code?: unknown; message?: unknown };
  if (maybeError.name === "AbortError") return true;
  if (maybeError.code === "ERR_CANCELED" || maybeError.code === "ABORT_ERR") return true;
  const message =
    typeof maybeError.message === "string" ? maybeError.message : String(error);
  return /\b(aborted?|cancel(?:ed|led))\b/iu.test(message);
}

export function buildXiaomiTTSMessages(text: string, config: TTSConfig) {
  return [
    {
      role: "user",
      content: config.xiaomiStylePrompt || "自然、平稳、适合长时间听书。",
    },
    {
      role: "assistant",
      content: text,
    },
  ];
}

export function buildXiaomiTTSUrl(config: Pick<TTSConfig, "xiaomiBaseUrl">): string {
  return joinUrl(config.xiaomiBaseUrl || DEFAULT_XIAOMI_TTS_BASE_URL, "/chat/completions");
}

export function buildOpenAIChatTTSMessages(text: string, config: TTSConfig) {
  const stylePrompt = config.openaiTtsStylePrompt || "自然、平稳、适合长时间听书。";
  return [
    {
      role: "user",
      content: stylePrompt,
    },
    {
      role: "assistant",
      content: text,
    },
  ];
}

export async function fetchXiaomiTTSWav(text: string, config: TTSConfig): Promise<Uint8Array> {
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
        format: "wav",
        voice: normalizeXiaomiTTSVoice(config.xiaomiVoice),
      },
    }),
  });

  if (!response.ok) {
    throw await buildTTSHttpError("Xiaomi MiMo TTS", response);
  }

  const result = (await response.json()) as {
    choices?: Array<{ message?: { audio?: { data?: string } } }>;
  };
  const audioData = result.choices?.[0]?.message?.audio?.data;
  if (!audioData) throw new Error("No audio data in Xiaomi MiMo response");
  return base64ToBytes(audioData);
}

async function requestSpeech(text: string, config: TTSConfig, signal: AbortSignal): Promise<Uint8Array> {

  const platform = getPlatformService();
  if (config.openaiTtsEndpoint === "chat-completions") {
    const response = await platform.fetch(joinUrl(config.openaiTtsBaseUrl, "/chat/completions"), {
      method: "POST",
      headers: openAIHeaders(config.openaiTtsApiKey),
      signal,
      body: JSON.stringify({
        model: config.openaiTtsModel,
        messages: buildOpenAIChatTTSMessages(text, config),
        audio: {
          format: config.openaiTtsFormat === "pcm16" ? "wav" : config.openaiTtsFormat,
          voice: config.openaiTtsVoice,
        },
      }),
    });

    if (!response.ok) {
      throw new Error(`OpenAI-compatible chat TTS failed: ${response.status}`);
    }

    const result = (await response.json()) as {
      choices?: Array<{ message?: { audio?: { data?: string } } }>;
    };
    const audioData = result.choices?.[0]?.message?.audio?.data;
    if (!audioData) throw new Error("No audio data in OpenAI-compatible chat TTS response");
    return base64ToBytes(audioData);
  }

  const response = await platform.fetch(joinUrl(config.openaiTtsBaseUrl, "/audio/speech"), {
    method: "POST",
    headers: openAIHeaders(config.openaiTtsApiKey),
      signal,
    body: JSON.stringify({
      model: config.openaiTtsModel,
      input: text,
      speed: config.rate,
      voice: config.openaiTtsVoice,
      response_format: config.openaiTtsFormat === "pcm16" ? "wav" : config.openaiTtsFormat,
    }),
  });

  if (!response.ok) {
    throw new Error(`OpenAI-compatible audio speech failed: ${response.status}`);
  }

  return new Uint8Array(await response.arrayBuffer());
}

const cachedSpeech = new Map<string, Uint8Array>();
let cachedBytes = 0;
const cacheLimit = 32 * 1024 * 1024;

/** Reject a bad encoding or a silent clip so that retry can request a fresh synthesis. */
export function discardTTSAudio(bytes: Uint8Array): void {
  for (const [key, value] of cachedSpeech) {
    if (value === bytes) {
      cachedSpeech.delete(key);
      cachedBytes -= bytes.byteLength;
      return;
    }
  }
}
interface SpeechRequest { promise: Promise<Uint8Array>; controller: AbortController; listeners: number }
const pendingSpeech = new Map<string, SpeechRequest>();

export async function fetchOpenAITTSAudio(text: string, config: TTSConfig, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const key = JSON.stringify([config.openaiTtsBaseUrl, config.openaiTtsEndpoint, config.openaiTtsApiKey,
    config.openaiTtsModel, config.openaiTtsVoice, config.rate, config.openaiTtsFormat, config.openaiTtsStylePrompt, text]);
  const cached = cachedSpeech.get(key);
  if (cached) { cachedSpeech.delete(key); cachedSpeech.set(key,cached); return cached; }
  let active = pendingSpeech.get(key);
  if (!active || active.controller.signal.aborted) {
    const controller = new AbortController();
    const promise = requestSpeech(text,config,AbortSignal.any([controller.signal,AbortSignal.timeout(45000)])).then(bytes => {
      controller.signal.throwIfAborted();
      if (!bytes.length) throw Error("Empty speech response");
      if (bytes.length <= cacheLimit) {
        while (cachedBytes + bytes.length > cacheLimit) {
          const oldest = cachedSpeech.keys().next().value!;
          cachedBytes -= cachedSpeech.get(oldest)!.byteLength; cachedSpeech.delete(oldest);
        }
        cachedBytes += bytes.length; cachedSpeech.set(key,bytes);
      }
      return bytes;
    }).finally(() => {if (pendingSpeech.get(key)?.controller === controller) pendingSpeech.delete(key);});
    active = { promise, controller, listeners:0 }; pendingSpeech.set(key,active);
  }
  const request=active;
  request.listeners++;
  let cancel: (() => void) | undefined;
  try {
    return await new Promise<Uint8Array>((resolve,reject) => {
      cancel=()=>reject(signal?.reason ?? new DOMException("Aborted","AbortError"));
      signal?.addEventListener("abort",cancel,{once:true});
      request.promise.then(resolve,reject);
    });
  } finally {
    if (cancel) signal?.removeEventListener("abort",cancel);
    if (--request.listeners === 0 && pendingSpeech.get(key)===request) request.controller.abort();
  }
}
export async function listSpeechCatalog(base: string, key: string, signal: AbortSignal) {
  const load = async (path:string) => {
    const response=await getPlatformService().fetch(joinUrl(base,path),{headers:openAIHeaders(key),signal});
    if (!response.ok) throw await buildTTSHttpError("Speech catalog",response);
    return response.json();
  };
  const [voices,models]=await Promise.all([load("/audio/voices"),load("/models")]);
  const ids=(list:unknown):string[] => Array.isArray(list) ? list.map(v=>typeof v==="string"?v:v?.id).filter(v=>typeof v==="string") : [];
  return {voices:ids(voices.voices ?? voices.data ?? voices), models:ids(models.data ?? models)};
}
