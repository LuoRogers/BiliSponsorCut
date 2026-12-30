import { SETTINGS_STORAGE_KEY } from "../shared/constants";
import { mergeProbsToSegments } from "../shared/protocol";
import {
  bumpStats,
  getActivePostProcessConfig,
  getSettings,
} from "../shared/storage";
import type {
  ContentMessage,
  DetectOutput,
  ExtensionSettings,
  InferRuntimeOptions,
  InferTimings,
  OffscreenResponse,
  PagePhase,
  PageReport,
  SponsorSegment,
  SubtitleLine,
  TimeProb,
} from "../shared/types";
import {
  fetchBiliAudioUrls,
  fetchBiliSubtitle,
  fetchVideoMeta,
  getCurrentBvidFromUrl,
} from "./bili";

const LOG = (...args: unknown[]) => console.log("[BSB-AI-WebGPU]", ...args);
const JP_KANA_RE = /[\u3040-\u309F\u30A0-\u30FF]/g;

function isJapaneseHeavy(lines: SubtitleLine[], ratioThreshold: number): boolean {
  let total = 0;
  let kana = 0;
  for (const ln of lines) {
    const t = ln.text || "";
    total += t.length;
    const m = t.match(JP_KANA_RE);
    if (m) kana += m.length;
  }
  return total > 0 && kana / total >= ratioThreshold;
}

function toRuntimeOptions(cfg: ExtensionSettings): InferRuntimeOptions {
  return {
    asrEngine: cfg.asrEngine,
    asrLanguage: cfg.asrLanguage,
    asrChunkSec: cfg.asrChunkSec,
    asrYieldMs: cfg.asrYieldMs,
    asrWithItn: cfg.asrWithItn,
    mmbertYieldMs: cfg.mmbertYieldMs,
    idleUnloadMmbertSec: cfg.idleUnloadMmbertSec,
    idleUnloadAsrSec: cfg.idleUnloadAsrSec,
  };
}

interface ContentState {
  currentUrlKey: string;
  currentVideoKey: string;
  reqSeq: number;
  settings: ExtensionSettings | null;
  timesProbs: TimeProb[];
  segments: SponsorSegment[];
  skippedKeys: Set<string>;
  boundVideo: HTMLVideoElement | null;
  toastEl: HTMLDivElement | null;
  toastTimer: number | null;
  activePromptKey: string;
  meta: { bvid: string; cid: string; title: string; duration: number } | null;
  subtitleLang: string;
  lineCount: number;
  phase: PagePhase;
  error?: string;
  cached: boolean;
  windowCount: number;
  maxProb: number;
  bucketCounts: Record<string, number>;
  timings: InferTimings | null;
  updatedAt: number;
  countedVideoKey: string;
}

const state: ContentState = {
  currentUrlKey: "",
  currentVideoKey: "",
  reqSeq: 0,
  settings: null,
  timesProbs: [],
  segments: [],
  skippedKeys: new Set(),
  boundVideo: null,
  toastEl: null,
  toastTimer: null,
  activePromptKey: "",
  meta: null,
  subtitleLang: "",
  lineCount: 0,
  phase: "idle",
  error: undefined,
  cached: false,
  windowCount: 0,
  maxProb: 0,
  bucketCounts: {},
  timings: null,
  updatedAt: 0,
  countedVideoKey: "",
};

function makeSegKey(seg: SponsorSegment): string {
  const [st, ed] = seg.segment;
  return `${state.currentVideoKey}#${Math.round(st)}-${Math.round(ed)}`;
}

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function safeSeek(video: HTMLVideoElement, target: number): void {
  const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : target;
  video.currentTime = Math.max(0, Math.min(target, Math.max(0, dur - 0.25)));
}

function buildPageReport(): PageReport {
  const skippedIndices: number[] = [];
  for (let i = 0; i < state.segments.length; i++) {
    if (state.skippedKeys.has(makeSegKey(state.segments[i]))) {
      skippedIndices.push(i);
    }
  }
  return {
    bvid: state.meta?.bvid ?? getCurrentBvidFromUrl(),
    cid: state.meta?.cid ?? "",
    title: state.meta?.title ?? "",
    duration: state.meta?.duration ?? 0,
    subtitleLang: state.subtitleLang,
    lineCount: state.lineCount,
    phase: state.phase,
    error: state.error,
    cached: state.cached,
    windowCount: state.windowCount,
    maxProb: state.maxProb,
    bucketCounts: state.bucketCounts,
    timings: state.timings,
    segments: state.segments,
    skippedIndices,
    updatedAt: state.updatedAt,
  };
}

function setPhase(phase: PagePhase, error?: string): void {
  state.phase = phase;
  state.error = error;
  state.updatedAt = Date.now();
}

function removeToast(): void {
  if (state.toastTimer !== null) {
    window.clearTimeout(state.toastTimer);
    state.toastTimer = null;
  }
  if (state.toastEl) {
    state.toastEl.remove();
    state.toastEl = null;
  }
  state.activePromptKey = "";
}

interface ToastButton {
  label: string;
  secondary?: boolean;
  close?: boolean;
  onClick: () => void;
}

function showToast(text: string, buttons: ToastButton[] = [], durationMs = 4200): void {
  removeToast();
  const el = document.createElement("div");
  el.className = "bsb-ai-toast";

  const span = document.createElement("span");
  span.textContent = text;
  el.appendChild(span);

  for (const btn of buttons) {
    const b = document.createElement("button");
    b.textContent = btn.label;
    if (btn.secondary) b.className = "secondary";
    b.onclick = () => {
      btn.onClick();
      if (btn.close !== false) removeToast();
    };
    el.appendChild(b);
  }

  document.body.appendChild(el);
  state.toastEl = el;
  if (durationMs > 0) {
    state.toastTimer = window.setTimeout(() => removeToast(), durationMs);
  }
}

function clearBar(): void {
  document.querySelectorAll(".bsb-ai-bar-layer").forEach((n) => n.remove());
}

function renderBar(): void {
  clearBar();
  const cfg = state.settings;
  if (!cfg || !cfg.enabled || !cfg.showBar || state.segments.length === 0) {
    return;
  }

  const video = document.querySelector("video");
  const duration =
    video && Number.isFinite(video.duration) && video.duration > 0
      ? video.duration
      : 0;
  if (!duration) return;

  const wrap =
    document.querySelector<HTMLElement>(".bpx-player-progress-schedule") ||
    document.querySelector<HTMLElement>(".bpx-player-progress-wrap .bpx-player-progress") ||
    document.querySelector<HTMLElement>(".bpx-player-progress-wrap");
  if (!wrap) return;

  if (getComputedStyle(wrap).position === "static") {
    wrap.style.position = "relative";
  }

  const layer = document.createElement("div");
  layer.className = "bsb-ai-bar-layer";

  for (const seg of state.segments) {
    const [st, ed] = seg.segment;
    const left = Math.max(0, Math.min(100, (st / duration) * 100));
    const width = Math.max(0.4, Math.min(100 - left, ((ed - st) / duration) * 100));
    const bar = document.createElement("div");
    bar.className = "bsb-ai-bar-seg";
    bar.style.left = `${left}%`;
    bar.style.width = `${width}%`;
    bar.title = `AI 商单: ${fmtTime(st)} - ${fmtTime(ed)} (置信度 ${(seg.confidence * 100).toFixed(1)}%)`;
    bar.onclick = (e) => {
      e.stopPropagation();
      const v = document.querySelector("video");
      if (v) safeSeek(v, ed);
    };
    layer.appendChild(bar);
  }

  wrap.appendChild(layer);
}

function recomputeSegmentsFromMemory(): void {
  const cfg = state.settings;
  if (!cfg || !cfg.enabled || state.timesProbs.length === 0) {
    state.segments = [];
    clearBar();
    return;
  }
  const pp = getActivePostProcessConfig(cfg);
  state.segments = mergeProbsToSegments(state.timesProbs, pp);
  state.updatedAt = Date.now();
  renderBar();
}

function onTimeUpdate(): void {
  const video = state.boundVideo;
  const cfg = state.settings;
  if (!video || !cfg || !cfg.enabled || state.segments.length === 0) return;

  const t = video.currentTime;
  for (let i = 0; i < state.segments.length; i++) {
    const seg = state.segments[i];
    const [st, ed] = seg.segment;
    if (t < st || t >= ed - 0.5) continue;

    const segKey = makeSegKey(seg);
    if (state.skippedKeys.has(segKey)) {
      continue;
    }

    if (cfg.autoSkip) {
      state.skippedKeys.add(segKey);
      const backTo = t;
      const target = Math.max(st + 0.5, ed + cfg.skipEndOffsetSec);
      const saved = Math.max(0, target - t);
      safeSeek(video, target);
      void bumpStats({ totalSkips: 1, totalSavedSeconds: saved });
      LOG(`自动跳过段 #${i + 1}/${state.segments.length}: ${fmtTime(st)} → ${fmtTime(target)}`);
      showToast(
        `已跳过商单 ${fmtTime(st)} → ${fmtTime(target)} (${(seg.confidence * 100).toFixed(0)}%)`,
        [
          {
            label: "撤销跳回",
            secondary: true,
            onClick: () => {
              const v = document.querySelector("video");
              if (v) safeSeek(v, backTo);
            },
          },
        ],
        cfg.toastDurationMs
      );
      return;
    }

    if (state.activePromptKey !== segKey) {
      state.activePromptKey = segKey;
      showToast(
        `检测到疑似商单 ${fmtTime(st)} → ${fmtTime(ed)} (${(seg.confidence * 100).toFixed(0)}%)`,
        [
          {
            label: "跳过",
            onClick: () => {
              state.skippedKeys.add(segKey);
              const v = document.querySelector("video");
              if (v) {
                const saved = Math.max(0, ed - v.currentTime);
                safeSeek(v, ed);
                void bumpStats({ totalSkips: 1, totalSavedSeconds: saved });
              }
            },
          },
          {
            label: "忽略",
            secondary: true,
            onClick: () => {
              state.skippedKeys.add(segKey);
            },
          },
        ],
        0
      );
    }
    return;
  }
}

function bindVideo(): void {
  const video = document.querySelector("video");
  if (!video || video === state.boundVideo) return;
  if (state.boundVideo) {
    state.boundVideo.removeEventListener("timeupdate", onTimeUpdate);
    state.boundVideo.removeEventListener("seeked", onTimeUpdate);
    state.boundVideo.removeEventListener("durationchange", renderBar);
  }
  state.boundVideo = video;
  video.addEventListener("timeupdate", onTimeUpdate);
  video.addEventListener("seeked", onTimeUpdate);
  video.addEventListener("durationchange", renderBar);
}

function getUrlKey(): string {
  const bvid = getCurrentBvidFromUrl();
  const p = new URL(location.href).searchParams.get("p") || "1";
  return bvid ? `${bvid}#p${p}` : "";
}

async function processCurrentVideo(forceRefresh = false): Promise<void> {
  const cfg = await getSettings();
  state.settings = cfg;

  const urlKey = getUrlKey();
  if (!urlKey) return;

  if (!cfg.enabled) {
    state.currentUrlKey = urlKey;
    clearBar();
    removeToast();
    setPhase("disabled");
    return;
  }

  if (!forceRefresh && urlKey === state.currentUrlKey && state.currentVideoKey) {
    bindVideo();
    return;
  }

  const bvid = getCurrentBvidFromUrl();
  if (!bvid) return;

  const mySeq = ++state.reqSeq;
  const tTotalStart = performance.now();
  state.currentUrlKey = urlKey;
  state.currentVideoKey = "";
  state.meta = { bvid, cid: "", title: "", duration: 0 };
  state.subtitleLang = "";
  state.lineCount = 0;
  state.timesProbs = [];
  state.segments = [];
  state.skippedKeys.clear();
  state.cached = false;
  state.windowCount = 0;
  state.maxProb = 0;
  state.bucketCounts = {};
  state.timings = null;
  clearBar();
  removeToast();
  bindVideo();
  setPhase("loading_meta");

  try {
    const tMetaStart = performance.now();
    const meta = await fetchVideoMeta(bvid);
    const metaMs = Math.round(performance.now() - tMetaStart);
    if (mySeq !== state.reqSeq) return;
    if (!meta) {
      setPhase("error", "获取视频元数据失败");
      return;
    }

    const videoKey = `${meta.bvid}:${meta.cid}`;
    state.currentVideoKey = videoKey;
    state.meta = meta;
    setPhase("loading_subtitle");

    const tSubStart = performance.now();
    const sub = await fetchBiliSubtitle(meta.bvid, meta.cid);
    const subtitleMs = Math.round(performance.now() - tSubStart);
    if (mySeq !== state.reqSeq) return;

    state.subtitleLang = sub.lang;
    state.lineCount = sub.lines.length;

    let resp: OffscreenResponse<DetectOutput> | undefined;
    const runtimeOptions = toRuntimeOptions(cfg);

    if (
      cfg.jpFilterEnabled &&
      sub.lines.length >= cfg.minSubtitleLines &&
      isJapaneseHeavy(sub.lines, cfg.jpKanaRatioThreshold)
    ) {
      LOG(`跳过日文假名占比过高字幕: ${videoKey}`);
      setPhase("no_subtitle");
      return;
    }

    if (sub.lines.length < cfg.minSubtitleLines) {
      if (!cfg.asrFallback) {
        LOG(`跳过无字幕/过短字幕 (${sub.lines.length} 行): ${videoKey}`);
        state.timings = {
          sessionLoadMs: 0,
          tokenizeMs: 0,
          inferOnlyMs: 0,
          totalInferMs: 0,
          metaMs,
          subtitleMs,
          endToEndMs: Math.round(performance.now() - tTotalStart),
        };
        setPhase("no_subtitle");
        return;
      }

      // 尝试本地 WebGPU SenseVoiceSmall ASR 兜底
      const audioUrls = await fetchBiliAudioUrls(meta.bvid, meta.cid);
      if (mySeq !== state.reqSeq) return;
      if (audioUrls.length === 0) {
        LOG(`无字幕且未获取到音频流: ${videoKey}`);
        setPhase("no_subtitle");
        return;
      }

      state.subtitleLang = "asr-zh";
      setPhase("asr_transcribing");
      LOG(`无字幕，触发本地 WebGPU ASR 兜底 ${videoKey} | ${meta.title} (${audioUrls.length} 个候选流)`);

      resp = (await chrome.runtime.sendMessage({
        type: "DETECT_FROM_AUDIO",
        reqId: mySeq,
        payload: {
          bvid: meta.bvid,
          cid: meta.cid,
          title: meta.title,
          duration: meta.duration,
          audioUrl: audioUrls[0],
          audioUrls,
          forceRefresh,
          runtimeOptions,
        },
      })) as OffscreenResponse<DetectOutput> | undefined;
    } else {
      setPhase("inferring");
      LOG(`开始本地 WebGPU 检测 ${videoKey} | ${meta.title} (${sub.lines.length} 行)`);

      resp = (await chrome.runtime.sendMessage({
        type: "DETECT",
        reqId: mySeq,
        payload: {
          bvid: meta.bvid,
          cid: meta.cid,
          title: meta.title,
          duration: meta.duration,
          subtitleLang: sub.lang,
          lines: sub.lines,
          forceRefresh,
          runtimeOptions,
        },
      })) as OffscreenResponse<DetectOutput> | undefined;
    }

    if (mySeq !== state.reqSeq) return;

    if (!resp || !resp.ok || !resp.data) {
      const errMsg = resp?.error || "无响应";
      LOG(`检测跳过/失败 ${videoKey}:`, errMsg);
      setPhase("error", errMsg);
      return;
    }

    if (resp.data.lineCount > 0) {
      state.lineCount = resp.data.lineCount;
    }
    if (resp.data.subtitleLang) {
      state.subtitleLang = resp.data.subtitleLang;
    }

    state.cached = resp.data.cached;
    state.windowCount = resp.data.windowCount;
    state.maxProb = resp.data.maxProb;
    state.bucketCounts = resp.data.bucketCounts || {};
    state.timings = {
      ...resp.data.timings,
      metaMs,
      subtitleMs,
      endToEndMs: Math.round(performance.now() - tTotalStart),
    };
    state.timesProbs = resp.data.timesProbs;
    recomputeSegmentsFromMemory();
    setPhase("ready");

    if (forceRefresh || state.countedVideoKey !== videoKey) {
      state.countedVideoKey = videoKey;
      void bumpStats({
        totalVideos: 1,
        sponsorVideos: state.segments.length > 0 ? 1 : 0,
        totalSegments: state.segments.length,
      });
    }

    LOG(
      `完成 ${videoKey} | cached=${resp.data.cached} | 总耗时=${state.timings.endToEndMs}ms | 命中 ${state.segments.length} 段`,
      state.segments
    );
  } catch (err) {
    if (mySeq !== state.reqSeq) return;
    const msg = err instanceof Error ? err.message : String(err);
    LOG(`检测异常:`, msg);
    setPhase("error", msg);
  }
}

// 供 Popup 查询当前视频检测报告、跳转预览或重检
chrome.runtime.onMessage.addListener(
  (msg: ContentMessage, _sender, sendResponse) => {
    if (msg.type === "GET_PAGE_REPORT") {
      sendResponse({ ok: true, data: buildPageReport() });
      return true;
    }
    if (msg.type === "SEEK_TO") {
      const v = document.querySelector("video");
      if (v) safeSeek(v, msg.time);
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === "REDETECT_CURRENT") {
      void processCurrentVideo(true);
      sendResponse({ ok: true });
      return true;
    }
    return false;
  }
);

// 监听 Popup 修改配置（如切换三档阈值、开关自动跳过/启用检测），零重推即时重绘
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes[SETTINGS_STORAGE_KEY]) return;
  void getSettings().then((next) => {
    const prevEnabled = state.settings?.enabled ?? false;
    state.settings = next;
    if (!next.enabled) {
      clearBar();
      removeToast();
      setPhase("disabled");
      return;
    }
    if (!prevEnabled && next.enabled) {
      void processCurrentVideo(false);
    } else {
      recomputeSegmentsFromMemory();
    }
  });
});

// SPA 路由监听
if ("navigation" in window) {
  (window as unknown as { navigation: EventTarget }).navigation.addEventListener(
    "navigatesuccess",
    () => {
      window.setTimeout(() => void processCurrentVideo(false), 300);
    }
  );
}
window.addEventListener("popstate", () => {
  window.setTimeout(() => void processCurrentVideo(false), 300);
});

window.setInterval(() => {
  bindVideo();
  const urlKey = getUrlKey();
  if (urlKey && urlKey !== state.currentUrlKey) {
    void processCurrentVideo(false);
  } else if (
    state.settings?.enabled &&
    state.settings?.showBar &&
    state.segments.length > 0 &&
    !document.querySelector(".bsb-ai-bar-layer")
  ) {
    renderBar();
  }
}, 1000);

window.setTimeout(() => void processCurrentVideo(false), 600);
