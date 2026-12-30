import {
  IDLE_UNLOAD_ASR_MS,
  TINYASR_MODEL_FILENAME,
  TINYASR_VAD_FILENAME,
} from "../../shared/constants";
import type { InferRuntimeOptions, SubtitleLine } from "../../shared/types";
import { readTinyAsrFileBuffer } from "../opfs";
import type { AsrTranscribeResult } from "./engine";

interface TinyAsrWord {
  text: string;
  start: number;
  end: number;
  join?: boolean;
}

const STRONG_PUNCT = new Set(["。", "！", "？", "!", "?"]);
const WEAK_PUNCT = new Set(["，", ",", "；", ";", "：", ":"]);

let tinyWorker: Worker | null = null;
let tinyReadyThreads = 0;
let tinyLoadPromise: Promise<void> | null = null;
let tinyQueue: Promise<unknown> = Promise.resolve();
let tinyIdleTimer: number | null = null;
let onTinyIdleRelease: (() => void) | null = null;
let msgSeq = 0;

export function setOnTinyAsrIdleReleaseCallback(cb: () => void): void {
  onTinyIdleRelease = cb;
}

function clearTinyIdleTimer(): void {
  if (tinyIdleTimer !== null) {
    self.clearTimeout(tinyIdleTimer);
    tinyIdleTimer = null;
  }
}

function touchTinyIdleTimer(timeoutMs = IDLE_UNLOAD_ASR_MS): void {
  clearTinyIdleTimer();
  tinyIdleTimer = self.setTimeout(() => {
    tinyIdleTimer = null;
    if (tinyWorker) {
      console.log("[BSB-AI-WebGPU] tinyasr 闲置超时，自动释放内存");
      void releaseTinyAsr().then(() => onTinyIdleRelease?.());
    }
  }, Math.max(10_000, timeoutMs));
}

export function isTinyAsrLoaded(): boolean {
  return tinyWorker !== null && tinyReadyThreads > 0;
}

function releaseTinyAsrRaw(): void {
  clearTinyIdleTimer();
  const w = tinyWorker;
  tinyWorker = null;
  tinyReadyThreads = 0;
  tinyLoadPromise = null;
  if (w) {
    try {
      w.postMessage({ type: "dispose", id: ++msgSeq });
    } catch {
      // ignore
    }
    w.terminate();
  }
}

export function releaseTinyAsr(): Promise<void> {
  clearTinyIdleTimer();
  const task = tinyQueue.then(
    () => releaseTinyAsrRaw(),
    () => releaseTinyAsrRaw()
  );
  tinyQueue = task.catch(() => {});
  return task;
}

function isGzipBuffer(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 2) return false;
  const view = new Uint8Array(buf, 0, 2);
  return view[0] === 0x1f && view[1] === 0x8b;
}

async function gunzipIfNeeded(buf: ArrayBuffer): Promise<ArrayBuffer> {
  if (!isGzipBuffer(buf)) return buf;
  const stream = new Blob([buf])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

function callWorker<T>(
  w: Worker,
  payload: Record<string, unknown>,
  transfer: Transferable[] = [],
  onProgress?: (done: number, total: number) => void
): Promise<T> {
  const id = ++msgSeq;
  return new Promise<T>((resolve, reject) => {
    const onMsg = (ev: MessageEvent) => {
      const data = ev.data;
      if (!data || data.id !== id) return;
      if (data.type === "progress") {
        onProgress?.(data.done, data.total);
        return;
      }
      cleanup();
      if (data.type === "error") {
        reject(new Error(data.error || "tinyasr worker error"));
      } else {
        resolve(data as T);
      }
    };
    const onErr = (ev: ErrorEvent) => {
      cleanup();
      reject(new Error(ev.message || "tinyasr worker crashed"));
    };
    const cleanup = () => {
      w.removeEventListener("message", onMsg);
      w.removeEventListener("error", onErr);
    };
    w.addEventListener("message", onMsg);
    w.addEventListener("error", onErr);
    w.postMessage({ ...payload, id }, transfer);
  });
}

async function ensureTinyAsrLoaded(): Promise<void> {
  if (tinyWorker && tinyReadyThreads > 0) return;
  if (tinyLoadPromise) return tinyLoadPromise;

  tinyLoadPromise = (async () => {
    const [rawModel, rawVad] = await Promise.all([
      readTinyAsrFileBuffer(TINYASR_MODEL_FILENAME),
      readTinyAsrFileBuffer(TINYASR_VAD_FILENAME),
    ]);
    const [modelBuf, vadBuf] = await Promise.all([
      gunzipIfNeeded(rawModel),
      gunzipIfNeeded(rawVad),
    ]);

    const worker = new Worker(chrome.runtime.getURL("tinyasr/worker.js"));
    const threads = Math.min(8, Math.max(2, (navigator.hardwareConcurrency || 4) - 1));
    const initResp = await callWorker<{ type: "ready"; threads: number }>(
      worker,
      {
        type: "init",
        threads,
        helperUrl: chrome.runtime.getURL("tinyasr/helper.js"),
        mtUrls: [
          chrome.runtime.getURL("tinyasr/tinyasr-mt-relaxed.wasm"),
          chrome.runtime.getURL("tinyasr/tinyasr-mt.wasm"),
        ],
        stUrls: [
          chrome.runtime.getURL("tinyasr/tinyasr-relaxed.wasm"),
          chrome.runtime.getURL("tinyasr/tinyasr.wasm"),
        ],
        model: modelBuf,
        vad: vadBuf,
      },
      [modelBuf, vadBuf]
    );

    tinyWorker = worker;
    tinyReadyThreads = initResp.threads || 1;
    console.log(`[BSB-AI-WebGPU] tinyasr Worker 就绪 (threads=${tinyReadyThreads}, crossOriginIsolated=${self.crossOriginIsolated})`);
  })();

  try {
    await tinyLoadPromise;
  } catch (err) {
    tinyLoadPromise = null;
    throw err;
  }
}

async function decodeAudioToPcm16k(buffer: ArrayBuffer): Promise<Float32Array> {
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(buffer);
    const targetLen = Math.ceil(decoded.duration * 16000);
    const offline = new OfflineAudioContext(1, targetLen, 16000);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0);
  } finally {
    await ctx.close();
  }
}

async function fetchAudioWithFallback(audioUrls: string[]): Promise<ArrayBuffer> {
  const candidates = audioUrls.filter(Boolean);
  if (candidates.length === 0) {
    throw new Error("未提供可用的音频流 URL");
  }
  let lastErr = "未知错误";
  for (let i = 0; i < candidates.length; i++) {
    const url = candidates[i];
    try {
      const resp = await fetch(url, { credentials: "omit", cache: "no-store" });
      if (!resp.ok) {
        lastErr = `HTTP ${resp.status}`;
        console.warn(`[BSB-AI-WebGPU] 音频流 #${i + 1}/${candidates.length} 失败 (${lastErr})`);
        continue;
      }
      return await resp.arrayBuffer();
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(`拉取 B 站音频流失败（已尝试 ${candidates.length} 个节点）: ${lastErr}`);
}

/**
 * 将 tinyasr 词级时间戳 JSON 序列切分为适合 mmbert-small-v5-pruned 的 3~7 秒字幕行
 */
function wordsToSubtitleLines(words: TinyAsrWord[]): SubtitleLine[] {
  if (words.length === 0) return [];
  const lines: SubtitleLine[] = [];
  let buf = "";
  let curStart: number | null = null;
  let lastEnd = 0;

  for (const w of words) {
    const tok = w.text || "";
    if (!tok) continue;
    if (curStart === null) {
      curStart = w.start;
      buf = tok;
    } else {
      buf += w.join ? tok : ` ${tok}`;
    }
    lastEnd = Math.max(lastEnd, w.end);

    const trimmed = buf.trim();
    const lastCh = trimmed.slice(-1);
    const dur = lastEnd - curStart;
    const shouldCut =
      (STRONG_PUNCT.has(lastCh) && (trimmed.length >= 6 || dur >= 2.2)) ||
      (WEAK_PUNCT.has(lastCh) && (trimmed.length >= 18 || dur >= 4.8)) ||
      (trimmed.length >= 38 && dur >= 5.5);

    if (shouldCut && trimmed) {
      lines.push({
        start: Math.round(curStart * 1000) / 1000,
        end: Math.round(Math.max(curStart + 0.1, lastEnd) * 1000) / 1000,
        text: trimmed,
      });
      buf = "";
      curStart = null;
    }
  }

  const rem = buf.trim();
  if (rem && curStart !== null) {
    if (lines.length > 0 && rem.length < 5) {
      lines[lines.length - 1].text = `${lines[lines.length - 1].text}${rem}`.trim();
      lines[lines.length - 1].end =
        Math.round(Math.max(lines[lines.length - 1].end, lastEnd) * 1000) / 1000;
    } else {
      lines.push({
        start: Math.round(curStart * 1000) / 1000,
        end: Math.round(Math.max(curStart + 0.1, lastEnd) * 1000) / 1000,
        text: rem,
      });
    }
  }

  return lines;
}

async function transcribeWithTinyAsrInternal(
  audioUrls: string[],
  runtimeOptions?: InferRuntimeOptions,
  onProgress?: (pct: number, label: string) => void
): Promise<AsrTranscribeResult> {
  clearTinyIdleTimer();
  const idleMs =
    typeof runtimeOptions?.idleUnloadAsrSec === "number"
      ? runtimeOptions.idleUnloadAsrSec * 1000
      : IDLE_UNLOAD_ASR_MS;

  try {
    onProgress?.(12, "拉取音频流...");
    const tFetch0 = performance.now();
    const audioBuf = await fetchAudioWithFallback(audioUrls);
    const audioFetchMs = Math.round(performance.now() - tFetch0);

    onProgress?.(16, "解码音频...");
    const tDec0 = performance.now();
    const pcm = await decodeAudioToPcm16k(audioBuf);
    const decodeMs = Math.round(performance.now() - tDec0);

    onProgress?.(20, "加载 tinyasr...");
    const tAsr0 = performance.now();
    await ensureTinyAsrLoaded();
    const worker = tinyWorker;
    if (!worker) {
      throw new Error("tinyasr Worker 未就绪");
    }

    const pcmCopy = pcm.slice().buffer;
    const resp = await callWorker<{
      type: "done";
      words: TinyAsrWord[];
      chunkCount: number;
    }>(
      worker,
      { type: "transcribe", pcm: pcmCopy },
      [pcmCopy],
      (done, total) => {
        const pct = 20 + Math.round((done / Math.max(1, total)) * 68);
        onProgress?.(pct, `tinyasr ${done}/${total}`);
      }
    );

    const lines = wordsToSubtitleLines(resp.words);
    const asrMs = Math.round(performance.now() - tAsr0);
    return {
      lines,
      audioFetchMs,
      decodeMs,
      asrMs,
      chunkCount: resp.chunkCount,
    };
  } finally {
    if (tinyWorker) {
      touchTinyIdleTimer(idleMs);
    }
  }
}

export function transcribeWithTinyAsr(
  audioUrls: string | string[],
  runtimeOptions?: InferRuntimeOptions,
  onProgress?: (pct: number, label: string) => void
): Promise<AsrTranscribeResult> {
  const list = Array.isArray(audioUrls) ? audioUrls : [audioUrls];
  const task = tinyQueue.then(
    () => transcribeWithTinyAsrInternal(list, runtimeOptions, onProgress),
    () => transcribeWithTinyAsrInternal(list, runtimeOptions, onProgress)
  );
  tinyQueue = task.catch(() => {});
  return task;
}
