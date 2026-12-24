import * as ort from "onnxruntime-web/webgpu";
import {
  IDLE_UNLOAD_MMBERT_MS,
  MODEL_FILENAME,
  MODEL_VERSION,
  PRESETS,
} from "../shared/constants";
import {
  aggregateWindowProbs,
  buildWindows,
  logitsToAdProbs,
  mergeProbsToSegments,
  padWindowToBucket,
} from "../shared/protocol";
import type {
  DetectInput,
  DetectOutput,
  TimeProb,
  WebGpuSupportInfo,
} from "../shared/types";
import { readOpfsFileBuffer } from "./opfs";
import { loadTokenizerFromOpfs, resetTokenizerCache } from "./tokenizer";

let session: ort.InferenceSession | null = null;
let loadPromise: Promise<void> | null = null;
let inferQueue: Promise<unknown> = Promise.resolve();
let ortConfigured = false;
let idleTimer: number | null = null;
let onIdleRelease: (() => void) | null = null;

export function setOnIdleReleaseCallback(cb: () => void): void {
  onIdleRelease = cb;
}

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    self.clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function touchIdleTimer(timeoutMs = IDLE_UNLOAD_MMBERT_MS): void {
  clearIdleTimer();
  idleTimer = self.setTimeout(() => {
    idleTimer = null;
    if (session) {
      console.log("[BSB-AI-WebGPU] mmBERT 闲置超时，自动释放内存");
      void releaseSession().then(() => onIdleRelease?.());
    }
  }, Math.max(10_000, timeoutMs));
}

function configureOrt(): void {
  if (ortConfigured) return;
  ort.env.wasm.wasmPaths = chrome.runtime.getURL("ort/");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ortConfigured = true;
}

export async function detectWebGpuSupport(): Promise<WebGpuSupportInfo> {
  const nav = navigator as Navigator & {
    gpu?: {
      requestAdapter: () => Promise<{ features: Set<string> } | null>;
    };
  };

  if (!nav.gpu) {
    return {
      supported: false,
      hasNavigatorGpu: false,
      hasAdapter: false,
      hasShaderF16: false,
      reason: "当前浏览器不支持 WebGPU (navigator.gpu 不可用)",
    };
  }

  try {
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) {
      return {
        supported: false,
        hasNavigatorGpu: true,
        hasAdapter: false,
        hasShaderF16: false,
        reason: "未检测到可用的 WebGPU 显卡适配器",
      };
    }

    const hasShaderF16 = adapter.features.has("shader-f16");
    if (!hasShaderF16) {
      return {
        supported: false,
        hasNavigatorGpu: true,
        hasAdapter: true,
        hasShaderF16: false,
        reason:
          "当前 GPU 不支持 shader-f16，MVP 版本暂仅支持 FP16 WebGPU 加速",
      };
    }

    return {
      supported: true,
      hasNavigatorGpu: true,
      hasAdapter: true,
      hasShaderF16: true,
    };
  } catch (err) {
    return {
      supported: false,
      hasNavigatorGpu: true,
      hasAdapter: false,
      hasShaderF16: false,
      reason: `WebGPU 初始化检测失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function isSessionLoaded(): boolean {
  return session !== null;
}

async function releaseSessionRaw(): Promise<void> {
  clearIdleTimer();
  const prev = session;
  session = null;
  loadPromise = null;
  resetTokenizerCache();
  if (prev) {
    try {
      await prev.release();
    } catch {
      // ignore release errors
    }
  }
}

export function releaseSession(): Promise<void> {
  clearIdleTimer();
  const task = inferQueue.then(
    () => releaseSessionRaw(),
    () => releaseSessionRaw()
  );
  inferQueue = task.catch(() => {});
  return task;
}

async function ensureSessionLoaded(): Promise<void> {
  if (session) return;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    const support = await detectWebGpuSupport();
    if (!support.supported) {
      throw new Error(support.reason || "当前设备不支持 WebGPU FP16");
    }

    configureOrt();
    await loadTokenizerFromOpfs();
    const modelBuffer = await readOpfsFileBuffer(MODEL_FILENAME);

    const created = await ort.InferenceSession.create(modelBuffer, {
      executionProviders: ["webgpu"],
      graphOptimizationLevel: "all",
    });

    session = created;
  })();

  try {
    await loadPromise;
  } catch (err) {
    loadPromise = null;
    throw err;
  }
}

async function runInferenceInternal(input: DetectInput): Promise<DetectOutput> {
  clearIdleTimer();
  const t0 = performance.now();
  const idleMs =
    typeof input.runtimeOptions?.idleUnloadMmbertSec === "number"
      ? input.runtimeOptions.idleUnloadMmbertSec * 1000
      : IDLE_UNLOAD_MMBERT_MS;
  try {
    const tLoadStart = performance.now();
    await ensureSessionLoaded();
    const tok = await loadTokenizerFromOpfs();
    const sessionLoadMs = Math.round(performance.now() - tLoadStart);

  const activeSession = session;
  if (!activeSession) {
    throw new Error("推理会话未就绪");
  }

  const cleanLines = input.lines
    .map((ln) => ({
      start: Math.max(0, Number(ln.start) || 0),
      end: Math.max(Math.max(0, Number(ln.start) || 0), Number(ln.end) || 0),
      text: (ln.text || "").trim(),
    }))
    .filter((ln) => ln.text.length > 0);

  if (cleanLines.length === 0) {
    return {
      bvid: input.bvid,
      cid: input.cid,
      modelVersion: MODEL_VERSION,
      cached: false,
      windowCount: 0,
      inferMs: 0,
      lineCount: 0,
      maxProb: 0,
      bucketCounts: {},
      timings: {
        sessionLoadMs,
        tokenizeMs: 0,
        inferOnlyMs: 0,
        totalInferMs: Math.round(performance.now() - t0),
      },
      timesProbs: [],
      segments: [],
    };
  }

  const tTokStart = performance.now();
  const windows = buildWindows(
    input.title,
    cleanLines,
    tok.encode,
    tok.clsId,
    tok.sepId
  );
  const tokenizeMs = Math.round(performance.now() - tTokStart);

  const bucketCounts: Record<string, number> = {};
  const tInferStart = performance.now();
  const windowResults: Array<{ cues: number[]; probs: Float32Array }> = [];
  for (const win of windows) {
    const { inputIds, attentionMask, bucketLen } = padWindowToBucket(
      win.ids,
      tok.padId
    );
    const bk = String(bucketLen);
    bucketCounts[bk] = (bucketCounts[bk] ?? 0) + 1;

    const inputIdsTensor = new ort.Tensor("int64", inputIds, [1, bucketLen]);
    const attentionMaskTensor = new ort.Tensor("int64", attentionMask, [
      1,
      bucketLen,
    ]);

    const outputs = await activeSession.run({
      input_ids: inputIdsTensor,
      attention_mask: attentionMaskTensor,
    });

    const outName = activeSession.outputNames[0] ?? "logits";
    const logitsTensor = outputs[outName];
    const logitsData = logitsTensor.data as Float32Array;
    const probs = logitsToAdProbs(logitsData, win.ids.length);
    windowResults.push({ cues: win.cues, probs });

    inputIdsTensor.dispose();
    attentionMaskTensor.dispose();
    logitsTensor.dispose();

    const yieldMs = input.runtimeOptions?.mmbertYieldMs ?? 20;
    if (yieldMs > 0) {
      await new Promise((r) => self.setTimeout(r, yieldMs));
    }
  }
  const inferOnlyMs = Math.round(performance.now() - tInferStart);

  const lineProbs = aggregateWindowProbs(cleanLines.length, windowResults);
  const maxProb = lineProbs.reduce((a, b) => (b > a ? b : a), 0);
  const timesProbs: TimeProb[] = cleanLines.map((ln, idx) => [
    Math.round(ln.start * 1000) / 1000,
    Math.round(ln.end * 1000) / 1000,
    lineProbs[idx],
  ]);

  const totalInferMs = Math.round(performance.now() - t0);
  const segments = mergeProbsToSegments(timesProbs, PRESETS.balanced);

  return {
    bvid: input.bvid,
    cid: input.cid,
    modelVersion: MODEL_VERSION,
    cached: false,
    windowCount: windows.length,
    inferMs: totalInferMs,
    lineCount: cleanLines.length,
    maxProb,
    bucketCounts,
    timings: {
      sessionLoadMs,
      tokenizeMs,
      inferOnlyMs,
      totalInferMs,
    },
    timesProbs,
    segments,
  };
  } finally {
    if (session) {
      touchIdleTimer(idleMs);
    }
  }
}

/**
 * 串行排队执行推理，防止并发 WebGPU session.run 冲突
 */
export function runInference(input: DetectInput): Promise<DetectOutput> {
  const task = inferQueue.then(
    () => runInferenceInternal(input),
    () => runInferenceInternal(input)
  );
  inferQueue = task.catch(() => {});
  return task;
}
