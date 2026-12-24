import { clearAllCache, getCachedEntry, putCachedEntry } from "../shared/cache";
import {
  ASR_CMVN_FILENAME,
  ASR_MODEL_FILENAME,
  ASR_TOKENS_FILENAME,
  MODEL_FILENAME,
  MODEL_VERSION,
  PRESETS,
  TOKENIZER_FILENAME,
} from "../shared/constants";
import { mergeProbsToSegments } from "../shared/protocol";
import type {
  DetectFromAudioInput,
  DetectInput,
  DetectOutput,
  EngineStatus,
  OffscreenResponse,
  RuntimeMessage,
} from "../shared/types";
import {
  isAsrSessionLoaded,
  releaseAsrSession,
  setOnAsrIdleReleaseCallback,
  transcribeFromAudioUrl,
} from "./asr/engine";
import {
  detectWebGpuSupport,
  isSessionLoaded,
  releaseSession,
  runInference,
  setOnIdleReleaseCallback,
} from "./engine";
import {
  clearOpfsAsrModels,
  clearOpfsModels,
  downloadAndImportPack,
  downloadAsrFileToOpfs,
  downloadFileToOpfs,
  getAsrStorageInfo,
  getStorageInfo,
} from "./opfs";

let downloading = false;
let downloadProgress = 0;
let downloadLabel = "";
let lastError: string | null = null;

async function buildStatus(): Promise<EngineStatus> {
  const [webgpu, storage, asrStorage] = await Promise.all([
    detectWebGpuSupport(),
    getStorageInfo(),
    getAsrStorageInfo(),
  ]);
  return {
    webgpu,
    storage,
    asrStorage,
    sessionLoaded: isSessionLoaded(),
    asrSessionLoaded: isAsrSessionLoaded(),
    downloading,
    downloadProgress,
    downloadLabel,
    lastError,
  };
}

async function emitStatusUpdate(): Promise<EngineStatus> {
  const status = await buildStatus();
  chrome.runtime
    .sendMessage({ type: "STATUS_UPDATE", status } satisfies RuntimeMessage)
    .catch(() => {});
  return status;
}

setOnIdleReleaseCallback(() => void emitStatusUpdate());
setOnAsrIdleReleaseCallback(() => void emitStatusUpdate());

async function handleDownloadModels(baseUrl: string): Promise<EngineStatus> {
  if (downloading) {
    throw new Error("正在下载中，请稍候");
  }
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  if (!cleanBase) {
    throw new Error("请先填写远程模型基础 URL");
  }

  downloading = true;
  downloadProgress = 0;
  downloadLabel = "准备下载...";
  lastError = null;
  await emitStatusUpdate();

  try {
    await releaseSession();

    downloadLabel = "下载 tokenizer.json...";
    await emitStatusUpdate();
    await downloadFileToOpfs(
      `${cleanBase}/${TOKENIZER_FILENAME}`,
      TOKENIZER_FILENAME,
      (loaded, total) => {
        if (total > 0) {
          downloadProgress = Math.min(5, Math.round((loaded / total) * 5));
          void emitStatusUpdate();
        }
      }
    );

    downloadProgress = 5;
    downloadLabel = "下载 model.fp16.onnx...";
    await emitStatusUpdate();

    const isHfLayout =
      cleanBase.includes("huggingface.co") ||
      cleanBase.includes("hf-mirror.com") ||
      cleanBase.includes("hf.co") ||
      cleanBase.includes("/resolve/");
    const candidateUrls = isHfLayout
      ? [`${cleanBase}/onnx/${MODEL_FILENAME}`, `${cleanBase}/${MODEL_FILENAME}`]
      : [`${cleanBase}/${MODEL_FILENAME}`, `${cleanBase}/onnx/${MODEL_FILENAME}`];

    let lastPush = 0;
    const onModelProgress = (loaded: number, total: number) => {
      if (total > 0) {
        const pct = 5 + Math.round((loaded / total) * 95);
        downloadProgress = Math.min(99, pct);
        downloadLabel = `下载模型 ${(loaded / 1024 / 1024).toFixed(1)} / ${(total / 1024 / 1024).toFixed(1)} MiB`;
        const now = Date.now();
        if (now - lastPush > 250) {
          lastPush = now;
          void emitStatusUpdate();
        }
      }
    };

    try {
      await downloadFileToOpfs(candidateUrls[0], MODEL_FILENAME, onModelProgress);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("HTTP 404") && candidateUrls[1]) {
        await downloadFileToOpfs(candidateUrls[1], MODEL_FILENAME, onModelProgress);
      } else {
        throw err;
      }
    }

    downloadProgress = 100;
    downloadLabel = "下载完成";
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    downloading = false;
    await emitStatusUpdate();
  }

  return buildStatus();
}

async function handleDownloadPack(url: string): Promise<EngineStatus> {
  if (downloading) {
    throw new Error("正在下载中，请稍候");
  }
  downloading = true;
  downloadProgress = 0;
  downloadLabel = "准备下载整合包...";
  lastError = null;
  await emitStatusUpdate();

  try {
    await Promise.all([releaseSession(), releaseAsrSession()]);
    let lastPush = 0;
    await downloadAndImportPack(url, (pct, label) => {
      downloadProgress = pct;
      downloadLabel = label;
      const now = Date.now();
      if (pct >= 100 || now - lastPush > 200) {
        lastPush = now;
        void emitStatusUpdate();
      }
    });
    downloadProgress = 100;
    downloadLabel = "整合包导入完成";
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    downloading = false;
    await emitStatusUpdate();
  }

  return buildStatus();
}

async function handleDownloadAsrModels(baseUrl: string): Promise<EngineStatus> {
  if (downloading) {
    throw new Error("正在下载中，请稍候");
  }
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  if (!cleanBase) {
    throw new Error("请先填写 ASR 模型基础 URL");
  }

  downloading = true;
  downloadProgress = 0;
  downloadLabel = "准备下载 ASR 模型...";
  lastError = null;
  await emitStatusUpdate();

  try {
    await releaseAsrSession();

    downloadLabel = "下载 tokens.txt...";
    await emitStatusUpdate();
    await downloadAsrFileToOpfs(
      `${cleanBase}/${ASR_TOKENS_FILENAME}`,
      ASR_TOKENS_FILENAME
    );

    downloadProgress = 2;
    downloadLabel = "下载 cmvn.json...";
    await emitStatusUpdate();
    await downloadAsrFileToOpfs(
      `${cleanBase}/${ASR_CMVN_FILENAME}`,
      ASR_CMVN_FILENAME
    );

    downloadProgress = 4;
    downloadLabel = "下载 SenseVoiceSmall model.fp16.onnx...";
    await emitStatusUpdate();

    let lastPush = 0;
    await downloadAsrFileToOpfs(
      `${cleanBase}/${ASR_MODEL_FILENAME}`,
      ASR_MODEL_FILENAME,
      (loaded, total) => {
        if (total > 0) {
          const pct = 4 + Math.round((loaded / total) * 96);
          downloadProgress = Math.min(99, pct);
          downloadLabel = `下载 ASR 模型 ${(loaded / 1024 / 1024).toFixed(1)} / ${(total / 1024 / 1024).toFixed(1)} MiB`;
          const now = Date.now();
          if (now - lastPush > 250) {
            lastPush = now;
            void emitStatusUpdate();
          }
        }
      }
    );

    downloadProgress = 100;
    downloadLabel = "ASR 模型下载完成";
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    downloading = false;
    await emitStatusUpdate();
  }

  return buildStatus();
}

async function handleDetectFromAudio(
  payload: DetectFromAudioInput
): Promise<DetectOutput> {
  const preset = PRESETS.balanced;

  if (!payload.forceRefresh) {
    const cached = await getCachedEntry(
      payload.bvid,
      payload.cid,
      MODEL_VERSION
    );
    if (cached) {
      const maxProb = cached.timesProbs.reduce((a, x) => (x[2] > a ? x[2] : a), 0);
      return {
        bvid: payload.bvid,
        cid: payload.cid,
        modelVersion: MODEL_VERSION,
        cached: true,
        windowCount: cached.windowCount,
        inferMs: cached.inferMs,
        lineCount: cached.lineCount,
        maxProb,
        bucketCounts: {},
        timings: {
          sessionLoadMs: 0,
          tokenizeMs: 0,
          inferOnlyMs: 0,
          totalInferMs: 0,
        },
        timesProbs: cached.timesProbs,
        segments: mergeProbsToSegments(cached.timesProbs, preset),
      };
    }
  }

  const candidateUrls =
    payload.audioUrls && payload.audioUrls.length > 0
      ? payload.audioUrls
      : [payload.audioUrl];
  const asrRes = await transcribeFromAudioUrl(
    candidateUrls,
    payload.runtimeOptions
  );
  if (asrRes.lines.length === 0) {
    throw new Error("ASR 转写未产出有效字幕文本");
  }

  const out = await handleDetect({
    bvid: payload.bvid,
    cid: payload.cid,
    title: payload.title,
    duration: payload.duration,
    subtitleLang: "asr-zh",
    lines: asrRes.lines,
    forceRefresh: true,
    runtimeOptions: payload.runtimeOptions,
  });

  return {
    ...out,
    timings: {
      ...out.timings,
      asrMs: asrRes.asrMs,
      asrAudioFetchMs: asrRes.audioFetchMs,
      asrDecodeMs: asrRes.decodeMs,
      asrChunkCount: asrRes.chunkCount,
    },
  };
}

async function handleDetect(payload: DetectInput): Promise<DetectOutput> {
  const preset = PRESETS.balanced;

  if (!payload.forceRefresh) {
    const cached = await getCachedEntry(
      payload.bvid,
      payload.cid,
      MODEL_VERSION
    );
    if (cached) {
      const maxProb = cached.timesProbs.reduce((a, x) => (x[2] > a ? x[2] : a), 0);
      return {
        bvid: payload.bvid,
        cid: payload.cid,
        modelVersion: MODEL_VERSION,
        cached: true,
        windowCount: cached.windowCount,
        inferMs: cached.inferMs,
        lineCount: cached.lineCount,
        maxProb,
        bucketCounts: {},
        timings: {
          sessionLoadMs: 0,
          tokenizeMs: 0,
          inferOnlyMs: 0,
          totalInferMs: 0,
        },
        timesProbs: cached.timesProbs,
        segments: mergeProbsToSegments(cached.timesProbs, preset),
      };
    }
  }

  const result = await runInference(payload);
  lastError = null;

  await putCachedEntry({
    key: `${payload.bvid}:${payload.cid}:${MODEL_VERSION}`,
    bvid: payload.bvid,
    cid: payload.cid,
    modelVersion: MODEL_VERSION,
    title: payload.title,
    duration: payload.duration,
    subtitleLang: payload.subtitleLang,
    lineCount: result.lineCount,
    windowCount: result.windowCount,
    inferMs: result.inferMs,
    timesProbs: result.timesProbs,
    createdAt: Date.now(),
  });

  await emitStatusUpdate();
  return {
    ...result,
    segments: mergeProbsToSegments(result.timesProbs, preset),
  };
}

chrome.runtime.onMessage.addListener(
  (
    msg: RuntimeMessage & { __target?: string },
    _sender,
    sendResponse: (resp: OffscreenResponse) => void
  ) => {
    if (msg.__target !== "offscreen") {
      return false;
    }

    (async () => {
      try {
        switch (msg.type) {
          case "OFFSCREEN_PING":
            sendResponse({ ok: true, data: "pong" });
            return;

          case "GET_STATUS": {
            const status = await buildStatus();
            sendResponse({ ok: true, data: status });
            return;
          }

          case "DOWNLOAD_MODELS": {
            const status = await handleDownloadModels(msg.baseUrl);
            sendResponse({ ok: true, data: status });
            return;
          }

          case "DOWNLOAD_ASR_MODELS": {
            const status = await handleDownloadAsrModels(msg.baseUrl);
            sendResponse({ ok: true, data: status });
            return;
          }

          case "DOWNLOAD_PACK": {
            const status = await handleDownloadPack(msg.url);
            sendResponse({ ok: true, data: status });
            return;
          }

          case "MODEL_UPDATED": {
            await Promise.all([releaseSession(), releaseAsrSession()]);
            lastError = null;
            const status = await emitStatusUpdate();
            sendResponse({ ok: true, data: status });
            return;
          }

          case "CLEAR_MODELS": {
            await releaseSession();
            await clearOpfsModels();
            lastError = null;
            const status = await emitStatusUpdate();
            sendResponse({ ok: true, data: status });
            return;
          }

          case "CLEAR_ASR_MODELS": {
            await releaseAsrSession();
            await clearOpfsAsrModels();
            lastError = null;
            const status = await emitStatusUpdate();
            sendResponse({ ok: true, data: status });
            return;
          }

          case "RELEASE_MEMORY": {
            await Promise.all([releaseSession(), releaseAsrSession()]);
            lastError = null;
            const status = await emitStatusUpdate();
            sendResponse({ ok: true, data: status });
            return;
          }

          case "CLEAR_CACHE": {
            await clearAllCache();
            sendResponse({ ok: true });
            return;
          }

          case "DETECT": {
            const out = await handleDetect(msg.payload);
            sendResponse({ ok: true, data: out });
            return;
          }

          case "DETECT_FROM_AUDIO": {
            const out = await handleDetectFromAudio(msg.payload);
            sendResponse({ ok: true, data: out });
            return;
          }

          default:
            sendResponse({ ok: false, error: `未知消息类型: ${(msg as { type: string }).type}` });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        lastError = message;
        void emitStatusUpdate();
        sendResponse({ ok: false, error: message });
      }
    })();

    return true;
  }
);
