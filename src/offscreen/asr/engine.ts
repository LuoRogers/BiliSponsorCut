import * as ort from "onnxruntime-web/webgpu";
import {
  ASR_CMVN_FILENAME,
  ASR_MODEL_FILENAME,
  ASR_TOKENS_FILENAME,
  IDLE_UNLOAD_ASR_MS,
} from "../../shared/constants";
import type { InferRuntimeOptions, SubtitleLine } from "../../shared/types";
import { detectWebGpuSupport } from "../engine";
import { readAsrFileBuffer, readAsrFileText } from "../opfs";
import { ctcGreedyDecode, parseTokensTxt, stampsToSubtitleLines } from "./ctc";
import { type CmvnParams, extractSenseVoiceFeatures } from "./fbank";

let asrSession: ort.InferenceSession | null = null;
let asrLoadPromise: Promise<void> | null = null;
let asrTokens: string[] | null = null;
let asrCmvn: CmvnParams | null = null;
let asrIdleTimer: number | null = null;
let asrQueue: Promise<unknown> = Promise.resolve();
let onAsrIdleRelease: (() => void) | null = null;

export function setOnAsrIdleReleaseCallback(cb: () => void): void {
  onAsrIdleRelease = cb;
}

function clearAsrIdleTimer(): void {
  if (asrIdleTimer !== null) {
    self.clearTimeout(asrIdleTimer);
    asrIdleTimer = null;
  }
}

function touchAsrIdleTimer(timeoutMs = IDLE_UNLOAD_ASR_MS): void {
  clearAsrIdleTimer();
  asrIdleTimer = self.setTimeout(() => {
    asrIdleTimer = null;
    if (asrSession) {
      console.log("[BSB-AI-WebGPU] SenseVoiceSmall 闲置超时，自动释放内存");
      void releaseAsrSession().then(() => onAsrIdleRelease?.());
    }
  }, Math.max(10_000, timeoutMs));
}

export function isAsrSessionLoaded(): boolean {
  return asrSession !== null;
}

async function releaseAsrSessionRaw(): Promise<void> {
  clearAsrIdleTimer();
  const prev = asrSession;
  asrSession = null;
  asrLoadPromise = null;
  asrTokens = null;
  asrCmvn = null;
  if (prev) {
    try {
      await prev.release();
    } catch {
      // ignore
    }
  }
}

export function releaseAsrSession(): Promise<void> {
  clearAsrIdleTimer();
  const task = asrQueue.then(
    () => releaseAsrSessionRaw(),
    () => releaseAsrSessionRaw()
  );
  asrQueue = task.catch(() => {});
  return task;
}

async function ensureAsrLoaded(): Promise<void> {
  if (asrSession && asrTokens && asrCmvn) return;
  if (asrLoadPromise) return asrLoadPromise;

  asrLoadPromise = (async () => {
    const support = await detectWebGpuSupport();
    if (!support.supported) {
      throw new Error(support.reason || "当前设备不支持 WebGPU FP16");
    }

    ort.env.wasm.wasmPaths = chrome.runtime.getURL("ort/");
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;

    const [tokensTxt, cmvnTxt, modelBuf] = await Promise.all([
      readAsrFileText(ASR_TOKENS_FILENAME),
      readAsrFileText(ASR_CMVN_FILENAME),
      readAsrFileBuffer(ASR_MODEL_FILENAME),
    ]);

    asrTokens = parseTokensTxt(tokensTxt);
    const cmvnRaw = JSON.parse(cmvnTxt) as {
      neg_mean: number[];
      inv_stddev: number[];
      lfr_m: number;
      lfr_n: number;
    };
    asrCmvn = {
      negMean: Float32Array.from(cmvnRaw.neg_mean),
      invStddev: Float32Array.from(cmvnRaw.inv_stddev),
      lfrM: cmvnRaw.lfr_m,
      lfrN: cmvnRaw.lfr_n,
    };

    asrSession = await ort.InferenceSession.create(modelBuf, {
      executionProviders: ["webgpu"],
      graphOptimizationLevel: "all",
    });
  })();

  try {
    await asrLoadPromise;
  } catch (err) {
    asrLoadPromise = null;
    throw err;
  }
}

/**
 * 15s 智能静音切分：在目标切点 ±2s 内找 50ms 能量最低点切开
 */
function splitPcmIntoChunks(
  pcm: Float32Array,
  chunkSec = 15,
  sr = 16000
): Array<{ startSec: number; endSec: number; data: Float32Array }> {
  const chunks: Array<{ startSec: number; endSec: number; data: Float32Array }> = [];
  const total = pcm.length;
  const targetLen = Math.round(chunkSec * sr);
  const searchRadius = Math.round(2.0 * sr);
  const winLen = Math.round(0.05 * sr);

  let cursor = 0;
  while (cursor < total) {
    if (total - cursor <= targetLen + searchRadius) {
      chunks.push({
        startSec: cursor / sr,
        endSec: total / sr,
        data: pcm.subarray(cursor, total),
      });
      break;
    }

    const ideal = cursor + targetLen;
    const lo = Math.max(cursor + Math.round(sr * 3), ideal - searchRadius);
    const hi = Math.min(total - winLen, ideal + searchRadius);
    let bestPos = ideal;
    let bestEnergy = Infinity;

    for (let pos = lo; pos < hi; pos += winLen) {
      let e = 0;
      for (let k = 0; k < winLen; k += 2) {
        const s = pcm[pos + k];
        e += s * s;
      }
      if (e < bestEnergy) {
        bestEnergy = e;
        bestPos = pos + (winLen >> 1);
      }
    }

    chunks.push({
      startSec: cursor / sr,
      endSec: bestPos / sr,
      data: pcm.subarray(cursor, bestPos),
    });
    cursor = bestPos;
  }

  return chunks;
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

export interface AsrTranscribeResult {
  lines: SubtitleLine[];
  audioFetchMs: number;
  decodeMs: number;
  asrMs: number;
  chunkCount: number;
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
        console.warn(`[BSB-AI-WebGPU] 音频流 #${i + 1}/${candidates.length} 失败 (${lastErr}): ${url.slice(0, 80)}`);
        continue;
      }
      return await resp.arrayBuffer();
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      console.warn(`[BSB-AI-WebGPU] 音频流 #${i + 1}/${candidates.length} 异常 (${lastErr})`);
    }
  }
  throw new Error(`拉取 B 站音频流失败（已尝试 ${candidates.length} 个节点）: ${lastErr}`);
}

async function transcribeFromAudioUrlInternal(
  audioUrls: string[],
  runtimeOptions?: InferRuntimeOptions,
  onProgress?: (pct: number, label: string) => void
): Promise<AsrTranscribeResult> {
  clearAsrIdleTimer();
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

    onProgress?.(20, "加载 SenseVoice...");
    const tAsr0 = performance.now();
    await ensureAsrLoaded();
    const activeSession = asrSession;
    const tokens = asrTokens;
    const cmvn = asrCmvn;
    if (!activeSession || !tokens || !cmvn) {
      throw new Error("ASR 推理会话未就绪");
    }

    const chunkSec = runtimeOptions?.asrChunkSec ?? 15;
    const langId = runtimeOptions?.asrLanguage ?? 3;
    const tnId = runtimeOptions?.asrWithItn === false ? 15 : 14;
    const yieldMs = runtimeOptions?.asrYieldMs ?? 50;

    const chunks = splitPcmIntoChunks(pcm, chunkSec, 16000);
    const allLines: SubtitleLine[] = [];

    for (let ci = 0; ci < chunks.length; ci++) {
      const ck = chunks[ci];
      const feat = extractSenseVoiceFeatures(ck.data, cmvn);
      if (feat.lfrFrames <= 0) continue;

      const xTensor = new ort.Tensor("float32", feat.data, [
        1,
        feat.lfrFrames,
        feat.featDim,
      ]);
      const lenTensor = new ort.Tensor(
        "int32",
        Int32Array.from([feat.lfrFrames]),
        [1]
      );
      const langTensor = new ort.Tensor("int32", Int32Array.from([langId]), [1]);
      const tnTensor = new ort.Tensor("int32", Int32Array.from([tnId]), [1]);

      const outputs = await activeSession.run({
        x: xTensor,
        x_length: lenTensor,
        language: langTensor,
        text_norm: tnTensor,
      });
      const logitsTensor = outputs.logits;
      const [, outFrames, vocabSize] = logitsTensor.dims as number[];
      const decoded = ctcGreedyDecode(
        logitsTensor.data as Float32Array,
        outFrames,
        vocabSize,
        tokens,
        ck.startSec,
        0.06
      );
      const ckLines = stampsToSubtitleLines(decoded.stamps, ck.endSec);
      for (const ln of ckLines) {
        allLines.push(ln);
      }

      xTensor.dispose();
      lenTensor.dispose();
      langTensor.dispose();
      tnTensor.dispose();
      logitsTensor.dispose();

      const pct = 20 + Math.round(((ci + 1) / Math.max(1, chunks.length)) * 68);
      onProgress?.(pct, `SenseVoice ${ci + 1}/${chunks.length}`);

      if (yieldMs > 0) {
        await new Promise((r) => self.setTimeout(r, yieldMs));
      }
    }

    const asrMs = Math.round(performance.now() - tAsr0);

    return {
      lines: allLines,
      audioFetchMs,
      decodeMs,
      asrMs,
      chunkCount: chunks.length,
    };
  } finally {
    if (asrSession) {
      touchAsrIdleTimer(idleMs);
    }
  }
}

export function transcribeFromAudioUrl(
  audioUrls: string | string[],
  runtimeOptions?: InferRuntimeOptions,
  onProgress?: (pct: number, label: string) => void
): Promise<AsrTranscribeResult> {
  const list = Array.isArray(audioUrls) ? audioUrls : [audioUrls];
  const task = asrQueue.then(
    () => transcribeFromAudioUrlInternal(list, runtimeOptions, onProgress),
    () => transcribeFromAudioUrlInternal(list, runtimeOptions, onProgress)
  );
  asrQueue = task.catch(() => {});
  return task;
}
