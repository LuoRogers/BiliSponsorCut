import type { OffscreenResponse, RuntimeMessage } from "../shared/types";

const OFFSCREEN_URL = "offscreen.html";
let creatingPromise: Promise<void> | null = null;

async function hasOffscreenDocument(): Promise<boolean> {
  const ctx = chrome.runtime as typeof chrome.runtime & {
    getContexts?: (filter: {
      contextTypes?: string[];
      documentUrls?: string[];
    }) => Promise<Array<{ documentUrl?: string }>>;
  };
  if (ctx.getContexts) {
    const targetUrl = chrome.runtime.getURL(OFFSCREEN_URL);
    const contexts = await ctx.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [targetUrl],
    });
    return contexts.length > 0;
  }
  return false;
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;
  if (creatingPromise) return creatingPromise;

  creatingPromise = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: ["WORKERS" as chrome.offscreen.Reason],
      justification: "Run WebGPU ONNX sponsor detection model in isolated context",
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("single offscreen document")) {
        throw err;
      }
    })
    .finally(() => {
      creatingPromise = null;
    });

  await creatingPromise;
}

function isWasmFatalError(errMsg?: string): boolean {
  if (!errMsg) return false;
  const lower = errMsg.toLowerCase();
  return (
    lower.includes("null function") ||
    lower.includes("function signature mismatch") ||
    lower.includes("memory access out of bounds")
  );
}

async function recycleOffscreenDocument(): Promise<void> {
  try {
    if (await hasOffscreenDocument()) {
      await chrome.offscreen.closeDocument();
    }
  } catch {
    // ignore
  }
  await ensureOffscreenDocument();
}

async function forwardToOffscreen(
  msg: RuntimeMessage
): Promise<OffscreenResponse> {
  await ensureOffscreenDocument();
  const sendOnce = (): Promise<OffscreenResponse> =>
    new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { ...msg, __target: "offscreen" },
        (resp: OffscreenResponse | undefined) => {
          if (chrome.runtime.lastError) {
            resolve({
              ok: false,
              error: chrome.runtime.lastError.message || "Offscreen 通信失败",
            });
            return;
          }
          resolve(resp ?? { ok: false, error: "Offscreen 无响应" });
        }
      );
    });

  const first = await sendOnce();
  if (
    !first.ok &&
    isWasmFatalError(first.error) &&
    (msg.type === "DETECT" || msg.type === "DETECT_FROM_AUDIO")
  ) {
    console.warn("[BSB-AI-BG] 检测到 WASM/ORT 状态异常，重建 Offscreen 并重试:", first.error);
    await recycleOffscreenDocument();
    return sendOnce();
  }
  return first;
}

chrome.runtime.onMessage.addListener(
  (
    msg: RuntimeMessage & { __target?: string },
    _sender,
    sendResponse: (resp: OffscreenResponse) => void
  ) => {
    // 忽略发往 offscreen 或状态广播
    if (
      msg.__target === "offscreen" ||
      msg.type === "STATUS_UPDATE" ||
      msg.type === "DETECT_PROGRESS"
    ) {
      return false;
    }

    if (
      msg.type === "GET_STATUS" ||
      msg.type === "DETECT" ||
      msg.type === "DETECT_FROM_AUDIO" ||
      msg.type === "DOWNLOAD_MODELS" ||
      msg.type === "DOWNLOAD_ASR_MODELS" ||
      msg.type === "DOWNLOAD_TINYASR_MODELS" ||
      msg.type === "DOWNLOAD_PACK" ||
      msg.type === "MODEL_UPDATED" ||
      msg.type === "CLEAR_MODELS" ||
      msg.type === "CLEAR_ASR_MODELS" ||
      msg.type === "CLEAR_TINYASR_MODELS" ||
      msg.type === "RELEASE_MEMORY" ||
      msg.type === "CLEAR_CACHE"
    ) {
      forwardToOffscreen(msg).then(sendResponse);
      return true;
    }

    return false;
  }
);
