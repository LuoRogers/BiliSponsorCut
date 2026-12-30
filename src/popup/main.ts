import {
  importPackFromBlob,
  type ManagedAsrFile,
  type ManagedModelFile,
  type ManagedTinyAsrFile,
  writeAsrFileFromBlob,
  writeOpfsFileFromBlob,
  writeTinyAsrFileFromBlob,
} from "../offscreen/opfs";
import {
  ASR_CMVN_FILENAME,
  ASR_MODEL_FILENAME,
  ASR_TOKENS_FILENAME,
  MODEL_FILENAME,
  PRESET_LIST,
  STATS_STORAGE_KEY,
  TINYASR_MODEL_FILENAME,
  TINYASR_VAD_FILENAME,
  TOKENIZER_FILENAME,
} from "../shared/constants";
import {
  getSettings,
  getStats,
  resetSettings,
  resetStats,
  saveSettings,
} from "../shared/storage";
import type {
  ContentMessage,
  EngineStatus,
  ExtensionSettings,
  LocalStats,
  OffscreenResponse,
  PageReport,
  PresetId,
  RuntimeMessage,
} from "../shared/types";

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element: #${id}`);
  return el as T;
}

const headerHome = $<HTMLElement>("header-home");
const headerSettings = $<HTMLElement>("header-settings");
const viewHome = $<HTMLDivElement>("view-home");
const viewSettings = $<HTMLDivElement>("view-settings");
const btnBackHome = $<HTMLButtonElement>("btn-back-home");
const saveToast = $<HTMLSpanElement>("save-toast");

const optShowBar = $<HTMLInputElement>("opt-showbar");
const optJpFilter = $<HTMLInputElement>("opt-jpfilter");
const optSkipOffset = $<HTMLInputElement>("opt-skip-offset");
const valSkipOffset = $<HTMLSpanElement>("val-skip-offset");
const optToastDur = $<HTMLInputElement>("opt-toast-dur");
const valToastDur = $<HTMLSpanElement>("val-toast-dur");
const optMinLines = $<HTMLInputElement>("opt-min-lines");
const valMinLines = $<HTMLSpanElement>("val-min-lines");
const optJpRatio = $<HTMLInputElement>("opt-jp-ratio");
const valJpRatio = $<HTMLSpanElement>("val-jp-ratio");
const optCustomPp = $<HTMLInputElement>("opt-custom-pp");
const customPpGrid = $<HTMLDivElement>("custom-pp-grid");
const optThr = $<HTMLInputElement>("opt-thr");
const valThr = $<HTMLSpanElement>("val-thr");
const optGap = $<HTMLInputElement>("opt-gap");
const valGap = $<HTMLSpanElement>("val-gap");
const optMinDur = $<HTMLInputElement>("opt-mindur");
const valMinDur = $<HTMLSpanElement>("val-mindur");
const optAsrEngine = $<HTMLSelectElement>("opt-asr-engine");
const optAsrItn = $<HTMLInputElement>("opt-asr-itn");
const optAsrLang = $<HTMLSelectElement>("opt-asr-lang");
const optAsrChunk = $<HTMLInputElement>("opt-asr-chunk");
const valAsrChunk = $<HTMLSpanElement>("val-asr-chunk");
const optAsrYield = $<HTMLInputElement>("opt-asr-yield");
const valAsrYield = $<HTMLSpanElement>("val-asr-yield");
const optMmYield = $<HTMLInputElement>("opt-mm-yield");
const valMmYield = $<HTMLSpanElement>("val-mm-yield");
const optMmIdle = $<HTMLInputElement>("opt-mm-idle");
const valMmIdle = $<HTMLSpanElement>("val-mm-idle");
const optAsrIdle = $<HTMLInputElement>("opt-asr-idle");
const valAsrIdle = $<HTMLSpanElement>("val-asr-idle");
const btnResetSettings = $<HTMLButtonElement>("btn-reset-settings");

let saveToastTimer: number | null = null;

function flashSaved(msg = "已保存"): void {
  saveToast.textContent = msg;
  saveToast.classList.add("show");
  if (saveToastTimer !== null) window.clearTimeout(saveToastTimer);
  saveToastTimer = window.setTimeout(() => saveToast.classList.remove("show"), 1400);
}

function setView(mode: "home" | "settings"): void {
  const isSettings = mode === "settings";
  headerHome.classList.toggle("hidden", isSettings);
  viewHome.classList.toggle("hidden", isSettings);
  headerSettings.classList.toggle("hidden", !isSettings);
  viewSettings.classList.toggle("hidden", !isSettings);
  document.body.scrollTop = 0;
  document.documentElement.scrollTop = 0;
}

function syncRangeTrack(el: HTMLInputElement): void {
  const min = Number(el.min) || 0;
  const max = Number(el.max) || 100;
  const val = Number(el.value);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  el.style.setProperty("--pct", `${Math.max(0, Math.min(100, pct))}%`);
}

function syncAllRangeTracks(): void {
  document
    .querySelectorAll<HTMLInputElement>('#view-settings input[type="range"]')
    .forEach(syncRangeTrack);
}

function applyAdvancedForm(s: ExtensionSettings): void {
  optShowBar.checked = s.showBar;
  optJpFilter.checked = s.jpFilterEnabled;

  optSkipOffset.value = String(s.skipEndOffsetSec);
  valSkipOffset.textContent = `${s.skipEndOffsetSec > 0 ? "+" : ""}${s.skipEndOffsetSec.toFixed(1)}s`;

  optToastDur.value = String(s.toastDurationMs / 1000);
  valToastDur.textContent = `${(s.toastDurationMs / 1000).toFixed(1)}s`;

  optMinLines.value = String(s.minSubtitleLines);
  valMinLines.textContent = String(s.minSubtitleLines);

  const jpPct = Math.round(s.jpKanaRatioThreshold * 100);
  optJpRatio.value = String(jpPct);
  valJpRatio.textContent = `${jpPct}%`;

  optCustomPp.checked = s.customPostProcessEnabled;
  customPpGrid.classList.toggle("disabled", !s.customPostProcessEnabled);
  optThr.value = String(s.customThreshold);
  valThr.textContent = s.customThreshold.toFixed(2);
  optGap.value = String(s.customMergeGap);
  valGap.textContent = `${s.customMergeGap.toFixed(1)}s`;
  optMinDur.value = String(s.customMinDur);
  valMinDur.textContent = `${s.customMinDur.toFixed(1)}s`;

  optAsrEngine.value = s.asrEngine;
  optAsrItn.checked = s.asrWithItn;
  optAsrLang.value = String(s.asrLanguage);
  optAsrChunk.value = String(s.asrChunkSec);
  valAsrChunk.textContent = `${s.asrChunkSec}s`;

  optAsrYield.value = String(s.asrYieldMs);
  valAsrYield.textContent = `${s.asrYieldMs}ms`;
  optMmYield.value = String(s.mmbertYieldMs);
  valMmYield.textContent = `${s.mmbertYieldMs}ms`;
  optMmIdle.value = String(s.idleUnloadMmbertSec);
  valMmIdle.textContent = `${s.idleUnloadMmbertSec}s`;
  optAsrIdle.value = String(s.idleUnloadAsrSec);
  valAsrIdle.textContent = `${s.idleUnloadAsrSec}s`;

  syncAllRangeTracks();
}

async function patchAndFlash(
  patch: Partial<ExtensionSettings>,
  msg?: string
): Promise<void> {
  await saveSettings(patch);
  flashSaved(msg);
}

const webgpuBadge = $<HTMLSpanElement>("webgpu-badge");
const btnOpenOptions = $<HTMLButtonElement>("btn-open-options");
const webgpuWarning = $<HTMLElement>("webgpu-warning");
const pagePhaseBadge = $<HTMLSpanElement>("page-phase-badge");
const btnRedetect = $<HTMLButtonElement>("btn-redetect");
const pageEmpty = $<HTMLDivElement>("page-empty");
const pageBody = $<HTMLDivElement>("page-body");
const pageTitle = $<HTMLDivElement>("page-title");
const pageMeta = $<HTMLDivElement>("page-meta");
const detectProgressWrap = $<HTMLDivElement>("detect-progress-wrap");
const detectProgressFill = $<HTMLDivElement>("detect-progress-fill");
const detectProgressLabel = $<HTMLDivElement>("detect-progress-label");
const segmentList = $<HTMLDivElement>("segment-list");
const timingGrid = $<HTMLDivElement>("timing-grid");
const bucketLine = $<HTMLDivElement>("bucket-line");
const statVideos = $<HTMLSpanElement>("stat-videos");
const statSegments = $<HTMLSpanElement>("stat-segments");
const statSkips = $<HTMLSpanElement>("stat-skips");
const statSaved = $<HTMLSpanElement>("stat-saved");
const btnResetStats = $<HTMLButtonElement>("btn-reset-stats");
const toggleEnabled = $<HTMLInputElement>("toggle-enabled");
const toggleAutoSkip = $<HTMLInputElement>("toggle-autoskip");
const toggleAsr = $<HTMLInputElement>("toggle-asr");
const presetGroup = $<HTMLDivElement>("preset-group");
const btnReleaseMem = $<HTMLButtonElement>("btn-release-mem");
const memPillMain = $<HTMLSpanElement>("mem-pill-main");
const memPillAsr = $<HTMLSpanElement>("mem-pill-asr");
const sponsorSummary = $<HTMLSpanElement>("sponsor-summary");
const asrSummary = $<HTMLSpanElement>("asr-summary");
const importPackInput = $<HTMLInputElement>("import-pack");
const packUrlInput = $<HTMLInputElement>("pack-url-input");
const btnDownloadPack = $<HTMLButtonElement>("btn-download-pack");
const modelStatus = $<HTMLSpanElement>("model-status");
const tokStatus = $<HTMLSpanElement>("tok-status");
const modelUrlInput = $<HTMLInputElement>("model-url-input");
const btnDownload = $<HTMLButtonElement>("btn-download");
const asrModelStatus = $<HTMLSpanElement>("asr-model-status");
const asrTokStatus = $<HTMLSpanElement>("asr-tok-status");
const asrCmvnStatus = $<HTMLSpanElement>("asr-cmvn-status");
const asrUrlInput = $<HTMLInputElement>("asr-url-input");
const btnDownloadAsr = $<HTMLButtonElement>("btn-download-asr");
const importAsrModelInput = $<HTMLInputElement>("import-asr-model");
const importAsrTokInput = $<HTMLInputElement>("import-asr-tok");
const importAsrCmvnInput = $<HTMLInputElement>("import-asr-cmvn");
const btnClearAsr = $<HTMLButtonElement>("btn-clear-asr");
const tinyModelStatus = $<HTMLSpanElement>("tiny-model-status");
const tinyVadStatus = $<HTMLSpanElement>("tiny-vad-status");
const tinyUrlInput = $<HTMLInputElement>("tiny-url-input");
const btnDownloadTiny = $<HTMLButtonElement>("btn-download-tiny");
const importTinyModelInput = $<HTMLInputElement>("import-tiny-model");
const importTinyVadInput = $<HTMLInputElement>("import-tiny-vad");
const btnClearTiny = $<HTMLButtonElement>("btn-clear-tiny");
const progressWrap = $<HTMLDivElement>("progress-wrap");
const progressFill = $<HTMLDivElement>("progress-fill");
const progressLabel = $<HTMLDivElement>("progress-label");
const importModelInput = $<HTMLInputElement>("import-model");
const importTokInput = $<HTMLInputElement>("import-tok");
const btnClearModels = $<HTMLButtonElement>("btn-clear-models");
const errorBox = $<HTMLDivElement>("error-box");
const btnClearCache = $<HTMLButtonElement>("btn-clear-cache");
const footerMsg = $<HTMLSpanElement>("footer-msg");

let footerTimer: number | null = null;
let activeTabId: number | null = null;

function flashFooter(msg: string): void {
  footerMsg.textContent = msg;
  if (footerTimer !== null) window.clearTimeout(footerTimer);
  footerTimer = window.setTimeout(() => {
    footerMsg.textContent = "";
  }, 2600);
}

function fmtSize(bytes: number): string {
  if (bytes <= 0) return "未导入";
  const mib = bytes / (1024 * 1024);
  return `${mib.toFixed(1)} MiB`;
}

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function fmtSaved(sec: number): string {
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const r = Math.round(sec % 60);
  return `${m}m${r}s`;
}

function showError(msg: string | null): void {
  if (!msg) {
    errorBox.classList.add("hidden");
    errorBox.textContent = "";
    return;
  }
  errorBox.classList.remove("hidden");
  errorBox.textContent = msg;
}

function renderStats(stats: LocalStats): void {
  statVideos.textContent = String(stats.totalVideos);
  statSegments.textContent = String(stats.totalSegments);
  statSkips.textContent = String(stats.totalSkips);
  statSaved.textContent = fmtSaved(stats.totalSavedSeconds);
}

function renderPresets(active: PresetId): void {
  presetGroup.innerHTML = "";
  for (const p of PRESET_LIST) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `preset-btn${p.id === active ? " active" : ""}`;
    btn.title = p.desc;
    btn.innerHTML = `<span class="p-label">${p.label}</span><span class="p-thr">阈值 ${p.threshold.toFixed(2)}</span>`;
    btn.onclick = async () => {
      await saveSettings({ preset: p.id, customPostProcessEnabled: false });
      renderPresets(p.id);
      flashFooter(`已切换至「${p.label}」档`);
      window.setTimeout(() => void refreshPageReport(), 120);
    };
    presetGroup.appendChild(btn);
  }
}

let lastReportBvid = "";
let liveProgressPct = 0;
let liveProgressLabel = "";

function renderDetectProgress(phase: PageReport["phase"]): void {
  const running =
    phase === "loading_meta" ||
    phase === "loading_subtitle" ||
    phase === "asr_transcribing" ||
    phase === "inferring";
  if (!running) {
    detectProgressWrap.classList.add("hidden");
    liveProgressPct = 0;
    liveProgressLabel = "";
    return;
  }
  detectProgressWrap.classList.remove("hidden");
  let pct = liveProgressPct;
  let label = liveProgressLabel;
  if (phase === "loading_meta" && pct < 5) {
    pct = 5;
    label = "拉取视频元数据...";
  } else if (phase === "loading_subtitle" && pct < 10) {
    pct = 10;
    label = "拉取字幕...";
  } else if (phase === "asr_transcribing" && pct < 12) {
    pct = 12;
    label = "准备 ASR 转写...";
  } else if (phase === "inferring" && pct < 90) {
    pct = 90;
    label = "商单检测推理中...";
  }
  detectProgressFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  detectProgressLabel.textContent = label || `${pct}%`;
}

function renderPageReport(report: PageReport | null): void {
  if (!report || !report.bvid) {
    lastReportBvid = "";
    detectProgressWrap.classList.add("hidden");
    pagePhaseBadge.className = "badge badge-muted";
    pagePhaseBadge.textContent = "非播放页";
    btnRedetect.classList.add("hidden");
    pageEmpty.classList.remove("hidden");
    pageEmpty.textContent = "请在 B 站播放页打开";
    pageBody.classList.add("hidden");
    return;
  }

  lastReportBvid = report.bvid;
  btnRedetect.classList.remove("hidden");
  pageEmpty.classList.add("hidden");
  pageBody.classList.remove("hidden");
  renderDetectProgress(report.phase);

  const phaseMap: Record<PageReport["phase"], { text: string; cls: string }> = {
    idle: { text: "等待中", cls: "badge-muted" },
    disabled: { text: "已暂停", cls: "badge-muted" },
    loading_meta: { text: "拉元数据", cls: "badge-warn" },
    loading_subtitle: { text: "拉字幕中", cls: "badge-warn" },
    no_subtitle: { text: "无字幕", cls: "badge-muted" },
    asr_transcribing: { text: "ASR 转写中", cls: "badge-warn" },
    inferring: { text: "推理中", cls: "badge-warn" },
    ready:
      report.segments.length > 0
        ? { text: `命中 ${report.segments.length} 段`, cls: "badge-ok" }
        : { text: "无商单", cls: "badge-muted" },
    error: { text: "检测异常", cls: "badge-err" },
  };
  const info = phaseMap[report.phase];
  pagePhaseBadge.className = `badge ${info.cls}`;
  pagePhaseBadge.textContent = info.text;

  pageTitle.textContent = report.title || report.bvid;
  const metaParts: string[] = [report.bvid];
  if (report.subtitleLang) metaParts.push(report.subtitleLang);
  if (report.lineCount > 0) metaParts.push(`${report.lineCount} 行字幕`);
  if (report.windowCount > 0) metaParts.push(`${report.windowCount} 窗口`);
  if (report.phase === "ready") {
    metaParts.push(report.cached ? "缓存命中" : "本地推理");
    metaParts.push(`最高 ${(report.maxProb * 100).toFixed(1)}%`);
  }
  pageMeta.textContent = metaParts.join(" · ");

  segmentList.innerHTML = "";
  if (report.phase === "error" && report.error) {
    const errDiv = document.createElement("div");
    errDiv.className = "error-box";
    errDiv.textContent = report.error;
    segmentList.appendChild(errDiv);
  } else if (report.phase === "ready" && report.segments.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted-line";
    empty.textContent = "未命中商单";
    segmentList.appendChild(empty);
  } else {
    const skippedSet = new Set(report.skippedIndices);
    report.segments.forEach((seg, idx) => {
      const [st, ed] = seg.segment;
      const dur = Math.max(0, Math.round(ed - st));
      const isSkipped = skippedSet.has(idx);
      const item = document.createElement("button");
      item.type = "button";
      item.className = `seg-item${isSkipped ? " skipped" : ""}`;
      item.title = "点击跳转到此片段开头";
      item.innerHTML = `
        <span class="seg-left">
          <span class="seg-idx">#${idx + 1}</span>
          <span>${fmtTime(st)} → ${fmtTime(ed)} (${dur}s)</span>
        </span>
        <span class="seg-right">
          <span>${(seg.confidence * 100).toFixed(1)}%</span>
          <span class="seg-state">${isSkipped ? "已跳过" : "待跳过"}</span>
        </span>
      `;
      item.onclick = async () => {
        if (activeTabId === null) return;
        await sendTab<void>(activeTabId, { type: "SEEK_TO", time: st });
        flashFooter(`已跳转至 ${fmtTime(st)}`);
      };
      segmentList.appendChild(item);
    });
  }

  timingGrid.innerHTML = "";
  const t = report.timings;
  if (t) {
    const cells: Array<[string, string]> = [
      ["元数据", `${t.metaMs ?? 0}ms`],
      ["字幕拉取", `${t.subtitleMs ?? 0}ms`],
      ["模型加载", `${t.sessionLoadMs}ms`],
      ["分词滑窗", `${t.tokenizeMs}ms`],
      ["WebGPU推理", `${t.inferOnlyMs}ms`],
      ["总耗时", `${t.endToEndMs ?? t.totalInferMs}ms`],
    ];
    if (typeof t.asrMs === "number") {
      cells.push(
        ["音频拉取", `${t.asrAudioFetchMs ?? 0}ms`],
        ["音频解码", `${t.asrDecodeMs ?? 0}ms`],
        [`ASR(${t.asrChunkCount ?? 0}块)`, `${t.asrMs}ms`]
      );
    }
    for (const [label, val] of cells) {
      const cell = document.createElement("div");
      cell.className = "timing-cell";
      cell.innerHTML = `<span class="t-label">${label}</span><span class="t-val">${val}</span>`;
      timingGrid.appendChild(cell);
    }
  }

  const bucketEntries = Object.entries(report.bucketCounts || {});
  if (bucketEntries.length > 0) {
    bucketLine.classList.remove("hidden");
    bucketLine.textContent =
      "分桶调用: " +
      bucketEntries
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .map(([k, v]) => `len=${k} ×${v}`)
        .join(" / ");
  } else {
    bucketLine.classList.add("hidden");
  }
}

function renderStatus(status: EngineStatus): void {
  if (status.webgpu.supported) {
    webgpuBadge.className = "badge badge-ok";
    webgpuBadge.textContent = "WebGPU FP16";
    webgpuWarning.classList.add("hidden");
  } else {
    webgpuBadge.className = "badge badge-err";
    webgpuBadge.textContent = "不支持 WebGPU";
    webgpuWarning.classList.remove("hidden");
    webgpuWarning.textContent =
      status.webgpu.reason || "当前设备不支持 WebGPU shader-f16";
  }

  modelStatus.textContent = status.storage.modelReady
    ? fmtSize(status.storage.modelSizeBytes)
    : "未就绪";
  modelStatus.className = `value ${status.storage.modelReady ? "ok" : "missing"}`;

  tokStatus.textContent = status.storage.tokenizerReady
    ? fmtSize(status.storage.tokenizerSizeBytes)
    : "未就绪";
  tokStatus.className = `value ${status.storage.tokenizerReady ? "ok" : "missing"}`;

  asrModelStatus.textContent = status.asrStorage.modelReady
    ? fmtSize(status.asrStorage.modelSizeBytes)
    : "未就绪";
  asrModelStatus.className = `value ${status.asrStorage.modelReady ? "ok" : "missing"}`;

  asrTokStatus.textContent = status.asrStorage.tokensReady
    ? `${Math.round(status.asrStorage.tokensSizeBytes / 1024)}K`
    : "未就绪";
  asrTokStatus.className = `value ${status.asrStorage.tokensReady ? "ok" : "missing"}`;

  asrCmvnStatus.textContent = status.asrStorage.cmvnReady
    ? `${Math.round(status.asrStorage.cmvnSizeBytes / 1024)}K`
    : "未就绪";
  asrCmvnStatus.className = `value ${status.asrStorage.cmvnReady ? "ok" : "missing"}`;

  const sponsorReady = status.storage.modelReady && status.storage.tokenizerReady;
  const sponsorTotal = status.storage.modelSizeBytes + status.storage.tokenizerSizeBytes;
  sponsorSummary.textContent = sponsorReady ? `就绪 (${fmtSize(sponsorTotal)})` : "未就绪";
  sponsorSummary.className = `value ${sponsorReady ? "ok" : "missing"}`;

  const asrReady =
    status.asrStorage.modelReady &&
    status.asrStorage.tokensReady &&
    status.asrStorage.cmvnReady;
  const asrTotal =
    status.asrStorage.modelSizeBytes +
    status.asrStorage.tokensSizeBytes +
    status.asrStorage.cmvnSizeBytes;
  const tinyReady =
    status.tinyAsrStorage.modelReady && status.tinyAsrStorage.vadReady;
  const tinyTotal =
    status.tinyAsrStorage.modelSizeBytes + status.tinyAsrStorage.vadSizeBytes;

  tinyModelStatus.textContent = status.tinyAsrStorage.modelReady
    ? fmtSize(status.tinyAsrStorage.modelSizeBytes)
    : "未就绪";
  tinyModelStatus.className = `value ${status.tinyAsrStorage.modelReady ? "ok" : "missing"}`;

  tinyVadStatus.textContent = status.tinyAsrStorage.vadReady
    ? fmtSize(status.tinyAsrStorage.vadSizeBytes)
    : "未就绪";
  tinyVadStatus.className = `value ${status.tinyAsrStorage.vadReady ? "ok" : "missing"}`;

  if (asrReady && tinyReady) {
    asrSummary.textContent = "SV + tiny";
    asrSummary.className = "value ok";
  } else if (asrReady) {
    asrSummary.textContent = `SV (${fmtSize(asrTotal)})`;
    asrSummary.className = "value ok";
  } else if (tinyReady) {
    asrSummary.textContent = `tiny (${fmtSize(tinyTotal)})`;
    asrSummary.className = "value ok";
  } else {
    asrSummary.textContent = "未就绪";
    asrSummary.className = "value missing";
  }

  memPillMain.className = `mem-pill${status.sessionLoaded ? " loaded" : ""}`;
  memPillMain.title = status.sessionLoaded ? "主模型已驻留内存" : "主模型已卸载";
  const anyAsrLoaded = status.asrSessionLoaded || status.tinyAsrLoaded;
  memPillAsr.className = `mem-pill${anyAsrLoaded ? " loaded" : ""}`;
  memPillAsr.title = anyAsrLoaded
    ? `已驻留: ${[status.asrSessionLoaded ? "SenseVoice" : "", status.tinyAsrLoaded ? "tinyasr" : ""].filter(Boolean).join("+")}`
    : "ASR 已卸载";

  if (status.downloading) {
    progressWrap.classList.remove("hidden");
    progressFill.style.width = `${status.downloadProgress}%`;
    progressLabel.textContent = status.downloadLabel || `${status.downloadProgress}%`;
    btnDownloadPack.disabled = true;
    btnDownload.disabled = true;
    btnDownloadAsr.disabled = true;
    btnClearModels.disabled = true;
    btnClearAsr.disabled = true;
  } else {
    progressWrap.classList.add("hidden");
    btnDownloadPack.disabled = false;
    btnDownload.disabled = false;
    btnDownloadAsr.disabled = false;
    btnClearModels.disabled = false;
    btnClearAsr.disabled = false;
  }

  showError(status.lastError);
}

async function sendBg<T>(msg: RuntimeMessage): Promise<OffscreenResponse<T>> {
  return (await chrome.runtime.sendMessage(msg)) as OffscreenResponse<T>;
}

async function sendTab<T>(
  tabId: number,
  msg: ContentMessage
): Promise<OffscreenResponse<T> | null> {
  try {
    return (await chrome.tabs.sendMessage(tabId, msg)) as OffscreenResponse<T>;
  } catch {
    return null;
  }
}

async function refreshStatus(): Promise<void> {
  const resp = await sendBg<EngineStatus>({ type: "GET_STATUS" });
  if (resp?.ok && resp.data) {
    renderStatus(resp.data);
  } else {
    showError(resp?.error || "获取引擎状态失败");
  }
}

async function refreshPageReport(): Promise<void> {
  if (activeTabId === null) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTabId = tab?.id ?? null;
  }
  if (activeTabId === null) {
    renderPageReport(null);
    return;
  }
  const resp = await sendTab<PageReport>(activeTabId, { type: "GET_PAGE_REPORT" });
  renderPageReport(resp?.ok && resp.data ? resp.data : null);
}

async function handleLocalImport(
  fileName: ManagedModelFile | ManagedAsrFile | ManagedTinyAsrFile,
  file: File,
  kind: "sponsor" | "asr" | "tinyasr" = "sponsor"
): Promise<void> {
  showError(null);
  progressWrap.classList.remove("hidden");
  progressFill.style.width = "0%";
  progressLabel.textContent = `正在写入 ${fileName}...`;
  btnDownloadPack.disabled = true;
  btnDownload.disabled = true;
  btnDownloadAsr.disabled = true;
  btnDownloadTiny.disabled = true;
  btnClearModels.disabled = true;
  btnClearAsr.disabled = true;
  btnClearTiny.disabled = true;

  try {
    let lastPct = -1;
    const onProg = (loaded: number, total: number) => {
      const pct = total > 0 ? Math.round((loaded / total) * 100) : 100;
      if (pct !== lastPct) {
        lastPct = pct;
        progressFill.style.width = `${pct}%`;
        progressLabel.textContent = `正在写入 ${fileName} (${pct}%)`;
      }
    };
    if (kind === "asr") {
      await writeAsrFileFromBlob(fileName as ManagedAsrFile, file, onProg);
    } else if (kind === "tinyasr") {
      await writeTinyAsrFileFromBlob(fileName as ManagedTinyAsrFile, file, onProg);
    } else {
      await writeOpfsFileFromBlob(fileName as ManagedModelFile, file, onProg);
    }
    const resp = await sendBg<EngineStatus>({ type: "MODEL_UPDATED" });
    if (resp?.ok && resp.data) {
      renderStatus(resp.data);
    } else {
      await refreshStatus();
    }
    flashFooter(`已导入 ${fileName}`);
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
    progressWrap.classList.add("hidden");
    btnDownloadPack.disabled = false;
    btnDownload.disabled = false;
    btnDownloadAsr.disabled = false;
    btnDownloadTiny.disabled = false;
    btnClearModels.disabled = false;
    btnClearAsr.disabled = false;
    btnClearTiny.disabled = false;
  }
}

async function init(): Promise<void> {
  const [settings, stats] = await Promise.all([getSettings(), getStats()]);
  toggleEnabled.checked = settings.enabled;
  toggleAutoSkip.checked = settings.autoSkip;
  toggleAsr.checked = settings.asrFallback;
  modelUrlInput.value = settings.modelBaseUrl;
  asrUrlInput.value = settings.asrBaseUrl;
  tinyUrlInput.value = settings.tinyasrBaseUrl;
  packUrlInput.value = settings.packUrl;
  renderPresets(settings.preset);
  renderStats(stats);
  applyAdvancedForm(settings);

  btnOpenOptions.onclick = () => setView("settings");
  btnBackHome.onclick = () => setView("home");

  optShowBar.onchange = () => void patchAndFlash({ showBar: optShowBar.checked });
  optJpFilter.onchange = () => void patchAndFlash({ jpFilterEnabled: optJpFilter.checked });

  optSkipOffset.oninput = () => {
    const v = Number(optSkipOffset.value);
    valSkipOffset.textContent = `${v > 0 ? "+" : ""}${v.toFixed(1)}s`;
  };
  optSkipOffset.onchange = () => void patchAndFlash({ skipEndOffsetSec: Number(optSkipOffset.value) });

  optToastDur.oninput = () => {
    valToastDur.textContent = `${Number(optToastDur.value).toFixed(1)}s`;
  };
  optToastDur.onchange = () =>
    void patchAndFlash({ toastDurationMs: Math.round(Number(optToastDur.value) * 1000) });

  optMinLines.oninput = () => {
    valMinLines.textContent = optMinLines.value;
  };
  optMinLines.onchange = () => void patchAndFlash({ minSubtitleLines: Number(optMinLines.value) });

  optJpRatio.oninput = () => {
    valJpRatio.textContent = `${optJpRatio.value}%`;
  };
  optJpRatio.onchange = () => void patchAndFlash({ jpKanaRatioThreshold: Number(optJpRatio.value) / 100 });

  optCustomPp.onchange = async () => {
    const on = optCustomPp.checked;
    customPpGrid.classList.toggle("disabled", !on);
    await patchAndFlash({ customPostProcessEnabled: on }, on ? "已启用自定义" : "已切回预设");
  };

  optThr.oninput = () => { valThr.textContent = Number(optThr.value).toFixed(2); };
  optThr.onchange = () => void patchAndFlash({ customThreshold: Number(optThr.value) });
  optGap.oninput = () => { valGap.textContent = `${Number(optGap.value).toFixed(1)}s`; };
  optGap.onchange = () => void patchAndFlash({ customMergeGap: Number(optGap.value) });
  optMinDur.oninput = () => { valMinDur.textContent = `${Number(optMinDur.value).toFixed(1)}s`; };
  optMinDur.onchange = () => void patchAndFlash({ customMinDur: Number(optMinDur.value) });

  optAsrEngine.onchange = () =>
    void patchAndFlash({
      asrEngine: optAsrEngine.value as "auto" | "sensevoice" | "tinyasr",
    });
  optAsrItn.onchange = () => void patchAndFlash({ asrWithItn: optAsrItn.checked });
  optAsrLang.onchange = () =>
    void patchAndFlash({ asrLanguage: Number(optAsrLang.value) === 0 ? 0 : 3 });
  optAsrChunk.oninput = () => { valAsrChunk.textContent = `${optAsrChunk.value}s`; };
  optAsrChunk.onchange = () => void patchAndFlash({ asrChunkSec: Number(optAsrChunk.value) });

  optAsrYield.oninput = () => { valAsrYield.textContent = `${optAsrYield.value}ms`; };
  optAsrYield.onchange = () => void patchAndFlash({ asrYieldMs: Number(optAsrYield.value) });
  optMmYield.oninput = () => { valMmYield.textContent = `${optMmYield.value}ms`; };
  optMmYield.onchange = () => void patchAndFlash({ mmbertYieldMs: Number(optMmYield.value) });
  optMmIdle.oninput = () => { valMmIdle.textContent = `${optMmIdle.value}s`; };
  optMmIdle.onchange = () => void patchAndFlash({ idleUnloadMmbertSec: Number(optMmIdle.value) });
  optAsrIdle.oninput = () => { valAsrIdle.textContent = `${optAsrIdle.value}s`; };
  optAsrIdle.onchange = () => void patchAndFlash({ idleUnloadAsrSec: Number(optAsrIdle.value) });

  btnResetSettings.onclick = async () => {
    const defaults = await resetSettings();
    toggleEnabled.checked = defaults.enabled;
    toggleAutoSkip.checked = defaults.autoSkip;
    toggleAsr.checked = defaults.asrFallback;
    modelUrlInput.value = defaults.modelBaseUrl;
    asrUrlInput.value = defaults.asrBaseUrl;
    packUrlInput.value = defaults.packUrl;
    renderPresets(defaults.preset);
    applyAdvancedForm(defaults);
    flashSaved("已恢复默认");
  };

  document
    .querySelectorAll<HTMLInputElement>('#view-settings input[type="range"]')
    .forEach((el) => {
      el.addEventListener("input", () => syncRangeTrack(el));
    });

  importPackInput.onchange = async () => {
    const file = importPackInput.files?.[0];
    importPackInput.value = "";
    if (!file) return;

    showError(null);
    progressWrap.classList.remove("hidden");
    progressFill.style.width = "0%";
    progressLabel.textContent = "解析整合包...";
    btnDownloadPack.disabled = true;
    btnDownload.disabled = true;
    btnDownloadAsr.disabled = true;
    btnClearModels.disabled = true;
    btnClearAsr.disabled = true;

    try {
      const manifest = await importPackFromBlob(file, (pct, label) => {
        progressFill.style.width = `${pct}%`;
        progressLabel.textContent = label;
      });
      const resp = await sendBg<EngineStatus>({ type: "MODEL_UPDATED" });
      if (resp?.ok && resp.data) {
        renderStatus(resp.data);
      } else {
        await refreshStatus();
      }
      flashFooter(`已导入: ${manifest.name}`);
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
      progressWrap.classList.add("hidden");
      btnDownloadPack.disabled = false;
      btnDownload.disabled = false;
      btnDownloadAsr.disabled = false;
      btnClearModels.disabled = false;
      btnClearAsr.disabled = false;
    }
  };

  packUrlInput.onchange = async () => {
    await saveSettings({ packUrl: packUrlInput.value });
  };

  btnDownloadPack.onclick = async () => {
    const url = packUrlInput.value.trim();
    await saveSettings({ packUrl: url });
    if (!url) {
      showError("请先填写整合包 .zip URL，或点击上方导入本地 .zip 文件");
      return;
    }
    showError(null);
    const resp = await sendBg<EngineStatus>({ type: "DOWNLOAD_PACK", url });
    if (resp?.ok && resp.data) {
      renderStatus(resp.data);
      flashFooter("整合包导入完成");
    } else {
      showError(resp?.error || "整合包下载失败");
    }
  };

  btnReleaseMem.onclick = async () => {
    const resp = await sendBg<EngineStatus>({ type: "RELEASE_MEMORY" });
    if (resp?.ok && resp.data) {
      renderStatus(resp.data);
      flashFooter("已释放模型内存");
    } else {
      showError(resp?.error || "释放内存失败");
    }
  };

  btnRedetect.onclick = async () => {
    if (activeTabId === null) return;
    await sendTab(activeTabId, { type: "REDETECT_CURRENT" });
    flashFooter("已触发重新检测");
    window.setTimeout(() => void refreshPageReport(), 250);
  };

  btnResetStats.onclick = async () => {
    const cleared = await resetStats();
    renderStats(cleared);
    flashFooter("已重置累计统计");
  };

  toggleEnabled.onchange = async () => {
    await saveSettings({ enabled: toggleEnabled.checked });
    flashFooter(toggleEnabled.checked ? "已启用检测" : "已暂停检测");
    window.setTimeout(() => void refreshPageReport(), 150);
  };

  toggleAutoSkip.onchange = async () => {
    await saveSettings({ autoSkip: toggleAutoSkip.checked });
    flashFooter(toggleAutoSkip.checked ? "已开启自动跳过" : "已切至手动跳过");
  };

  toggleAsr.onchange = async () => {
    await saveSettings({ asrFallback: toggleAsr.checked });
    flashFooter(toggleAsr.checked ? "已开启无字幕 ASR 兜底" : "已关闭 ASR 兜底");
  };

  modelUrlInput.onchange = async () => {
    await saveSettings({ modelBaseUrl: modelUrlInput.value });
  };

  asrUrlInput.onchange = async () => {
    await saveSettings({ asrBaseUrl: asrUrlInput.value });
  };

  btnDownloadAsr.onclick = async () => {
    const baseUrl = asrUrlInput.value.trim().replace(/\/+$/, "");
    await saveSettings({ asrBaseUrl: baseUrl });
    if (!baseUrl) {
      showError("请先输入 ASR 远程模型目录 URL，或点击下方导入本地文件");
      return;
    }
    showError(null);
    const resp = await sendBg<EngineStatus>({
      type: "DOWNLOAD_ASR_MODELS",
      baseUrl,
    });
    if (resp?.ok && resp.data) {
      renderStatus(resp.data);
      flashFooter("ASR 模型下载完成");
    } else {
      showError(resp?.error || "ASR 下载失败");
    }
  };

  importAsrModelInput.onchange = async () => {
    const file = importAsrModelInput.files?.[0];
    importAsrModelInput.value = "";
    if (!file) return;
    await handleLocalImport(ASR_MODEL_FILENAME, file, "asr");
  };

  importAsrTokInput.onchange = async () => {
    const file = importAsrTokInput.files?.[0];
    importAsrTokInput.value = "";
    if (!file) return;
    await handleLocalImport(ASR_TOKENS_FILENAME, file, "asr");
  };

  importAsrCmvnInput.onchange = async () => {
    const file = importAsrCmvnInput.files?.[0];
    importAsrCmvnInput.value = "";
    if (!file) return;
    await handleLocalImport(ASR_CMVN_FILENAME, file, "asr");
  };

  btnClearAsr.onclick = async () => {
    const resp = await sendBg<EngineStatus>({ type: "CLEAR_ASR_MODELS" });
    if (resp?.ok && resp.data) {
      renderStatus(resp.data);
      flashFooter("已清除本地 ASR 模型");
    } else {
      showError(resp?.error || "清除 ASR 模型失败");
    }
  };

  tinyUrlInput.onchange = () =>
    void saveSettings({ tinyasrBaseUrl: tinyUrlInput.value });

  btnDownloadTiny.onclick = async () => {
    const baseUrl = tinyUrlInput.value.trim().replace(/\/+$/, "");
    await saveSettings({ tinyasrBaseUrl: baseUrl });
    if (!baseUrl) {
      showError("请先输入 tinyasr 目录 URL");
      return;
    }
    showError(null);
    const resp = await sendBg<EngineStatus>({
      type: "DOWNLOAD_TINYASR_MODELS",
      baseUrl,
    });
    if (resp?.ok && resp.data) {
      renderStatus(resp.data);
      flashFooter("tinyasr 下载完成");
    } else {
      showError(resp?.error || "tinyasr 下载失败");
    }
  };

  importTinyModelInput.onchange = async () => {
    const file = importTinyModelInput.files?.[0];
    importTinyModelInput.value = "";
    if (!file) return;
    await handleLocalImport(TINYASR_MODEL_FILENAME, file, "tinyasr");
  };

  importTinyVadInput.onchange = async () => {
    const file = importTinyVadInput.files?.[0];
    importTinyVadInput.value = "";
    if (!file) return;
    await handleLocalImport(TINYASR_VAD_FILENAME, file, "tinyasr");
  };

  btnClearTiny.onclick = async () => {
    const resp = await sendBg<EngineStatus>({ type: "CLEAR_TINYASR_MODELS" });
    if (resp?.ok && resp.data) {
      renderStatus(resp.data);
      flashFooter("已清除 tinyasr");
    } else {
      showError(resp?.error || "清除 tinyasr 失败");
    }
  };

  btnDownload.onclick = async () => {
    const baseUrl = modelUrlInput.value.trim().replace(/\/+$/, "");
    await saveSettings({ modelBaseUrl: baseUrl });
    if (!baseUrl) {
      showError("请先输入远程模型目录 URL，或点击下方导入本地文件");
      return;
    }
    showError(null);
    const resp = await sendBg<EngineStatus>({
      type: "DOWNLOAD_MODELS",
      baseUrl,
    });
    if (resp?.ok && resp.data) {
      renderStatus(resp.data);
      flashFooter("模型下载完成");
    } else {
      showError(resp?.error || "下载失败");
    }
  };

  importModelInput.onchange = async () => {
    const file = importModelInput.files?.[0];
    importModelInput.value = "";
    if (!file) return;
    await handleLocalImport(MODEL_FILENAME, file);
  };

  importTokInput.onchange = async () => {
    const file = importTokInput.files?.[0];
    importTokInput.value = "";
    if (!file) return;
    await handleLocalImport(TOKENIZER_FILENAME, file);
  };

  btnClearModels.onclick = async () => {
    const resp = await sendBg<EngineStatus>({ type: "CLEAR_MODELS" });
    if (resp?.ok && resp.data) {
      renderStatus(resp.data);
      flashFooter("已清除本地模型");
    } else {
      showError(resp?.error || "清除模型失败");
    }
  };

  btnClearCache.onclick = async () => {
    const resp = await sendBg({ type: "CLEAR_CACHE" });
    if (resp?.ok) {
      flashFooter("已清除概率缓存");
    } else {
      showError(resp?.error || "清除缓存失败");
    }
  };

  chrome.runtime.onMessage.addListener((msg: RuntimeMessage) => {
    if (msg.type === "STATUS_UPDATE") {
      renderStatus(msg.status);
    } else if (msg.type === "DETECT_PROGRESS") {
      if (!lastReportBvid || msg.bvid === lastReportBvid) {
        liveProgressPct = msg.pct;
        liveProgressLabel = msg.label;
        detectProgressWrap.classList.remove("hidden");
        detectProgressFill.style.width = `${Math.max(0, Math.min(100, msg.pct))}%`;
        detectProgressLabel.textContent = `${msg.label} (${msg.pct}%)`;
      }
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes[STATS_STORAGE_KEY]) {
      void getStats().then(renderStats);
    }
  });

  await Promise.all([refreshStatus(), refreshPageReport()]);
  window.setInterval(() => void refreshPageReport(), 1000);
}

void init();
