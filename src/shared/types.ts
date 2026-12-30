export type PresetId = "balanced" | "steady" | "strict";

export interface PresetConfig {
  id: PresetId;
  label: string;
  desc: string;
  threshold: number;
  highThreshold?: number;
  mergeGap: number;
  minDur: number;
}

export interface SubtitleLine {
  start: number;
  end: number;
  text: string;
}

/** [start, end, prob] */
export type TimeProb = [number, number, number];

export interface SponsorSegment {
  segment: [number, number];
  category: "sponsor";
  actionType: "skip";
  confidence: number;
  maxProb: number;
  source: "ai-webgpu";
}

export type AsrEngineMode = "auto" | "sensevoice" | "tinyasr";

export interface ExtensionSettings {
  enabled: boolean;
  autoSkip: boolean;
  showBar: boolean;
  asrFallback: boolean;
  asrEngine: AsrEngineMode;
  preset: PresetId;
  modelBaseUrl: string;
  asrBaseUrl: string;
  tinyasrBaseUrl: string;
  packUrl: string;
  // 检测与跳过细节
  skipEndOffsetSec: number; // -3..2，负数提前收尾
  toastDurationMs: number; // 1500..10000
  minSubtitleLines: number; // 1..30
  jpFilterEnabled: boolean;
  jpKanaRatioThreshold: number; // 0.05..0.5
  // 自定义后处理（覆盖三档预设）
  customPostProcessEnabled: boolean;
  customThreshold: number; // 0.3..0.99
  customMergeGap: number; // 0..30
  customMinDur: number; // 0..60
  // ASR 参数
  asrLanguage: 0 | 3; // 3=zh, 0=auto
  asrChunkSec: number; // 8..30
  asrYieldMs: number; // 0..200
  asrWithItn: boolean;
  // 性能与内存
  mmbertYieldMs: number; // 0..100
  idleUnloadMmbertSec: number; // 10..600
  idleUnloadAsrSec: number; // 10..600
}

export interface WebGpuSupportInfo {
  supported: boolean;
  hasNavigatorGpu: boolean;
  hasAdapter: boolean;
  hasShaderF16: boolean;
  reason?: string;
}

export interface ModelStorageInfo {
  modelReady: boolean;
  tokenizerReady: boolean;
  modelSizeBytes: number;
  tokenizerSizeBytes: number;
  modelVersion: string;
  updatedAt: number | null;
}

export interface AsrStorageInfo {
  modelReady: boolean;
  tokensReady: boolean;
  cmvnReady: boolean;
  modelSizeBytes: number;
  tokensSizeBytes: number;
  cmvnSizeBytes: number;
}

export interface TinyAsrStorageInfo {
  modelReady: boolean;
  vadReady: boolean;
  modelSizeBytes: number;
  vadSizeBytes: number;
}

export interface EngineStatus {
  webgpu: WebGpuSupportInfo;
  storage: ModelStorageInfo;
  asrStorage: AsrStorageInfo;
  tinyAsrStorage: TinyAsrStorageInfo;
  sessionLoaded: boolean;
  asrSessionLoaded: boolean;
  tinyAsrLoaded: boolean;
  downloading: boolean;
  downloadProgress: number; // 0..100
  downloadLabel: string;
  lastError: string | null;
}

export interface DetectInput {
  bvid: string;
  cid: string;
  title: string;
  duration: number;
  subtitleLang: string;
  lines: SubtitleLine[];
  forceRefresh?: boolean;
  runtimeOptions?: InferRuntimeOptions;
}

export interface DetectFromAudioInput {
  bvid: string;
  cid: string;
  title: string;
  duration: number;
  audioUrl: string;
  audioUrls?: string[];
  forceRefresh?: boolean;
  runtimeOptions?: InferRuntimeOptions;
}

export interface InferRuntimeOptions {
  asrEngine?: AsrEngineMode;
  asrLanguage?: 0 | 3;
  asrChunkSec?: number;
  asrYieldMs?: number;
  asrWithItn?: boolean;
  mmbertYieldMs?: number;
  idleUnloadMmbertSec?: number;
  idleUnloadAsrSec?: number;
}

export interface InferTimings {
  sessionLoadMs: number;
  tokenizeMs: number;
  inferOnlyMs: number;
  totalInferMs: number;
  metaMs?: number;
  subtitleMs?: number;
  asrMs?: number;
  asrAudioFetchMs?: number;
  asrDecodeMs?: number;
  asrChunkCount?: number;
  endToEndMs?: number;
}

export interface DetectOutput {
  bvid: string;
  cid: string;
  modelVersion: string;
  cached: boolean;
  windowCount: number;
  inferMs: number;
  lineCount: number;
  subtitleLang?: string;
  maxProb: number;
  bucketCounts: Record<string, number>;
  timings: InferTimings;
  timesProbs: TimeProb[];
  segments: SponsorSegment[];
}

export interface CacheEntry {
  key: string; // `${bvid}:${cid}:${modelVersion}`
  bvid: string;
  cid: string;
  modelVersion: string;
  title: string;
  duration: number;
  subtitleLang: string;
  lineCount: number;
  windowCount: number;
  inferMs: number;
  timesProbs: TimeProb[];
  createdAt: number;
}

export interface LocalStats {
  totalVideos: number;
  sponsorVideos: number;
  totalSegments: number;
  totalSkips: number;
  totalSavedSeconds: number;
}

export type PagePhase =
  | "idle"
  | "disabled"
  | "loading_meta"
  | "loading_subtitle"
  | "no_subtitle"
  | "asr_transcribing"
  | "inferring"
  | "ready"
  | "error";

export interface PageReport {
  bvid: string;
  cid: string;
  title: string;
  duration: number;
  subtitleLang: string;
  lineCount: number;
  phase: PagePhase;
  error?: string;
  cached: boolean;
  windowCount: number;
  maxProb: number;
  bucketCounts: Record<string, number>;
  timings: InferTimings | null;
  segments: SponsorSegment[];
  skippedIndices: number[];
  updatedAt: number;
}

export type RuntimeMessage =
  | { type: "GET_STATUS" }
  | { type: "DETECT"; payload: DetectInput; reqId: number }
  | { type: "DETECT_FROM_AUDIO"; payload: DetectFromAudioInput; reqId: number }
  | { type: "DOWNLOAD_MODELS"; baseUrl: string }
  | { type: "DOWNLOAD_ASR_MODELS"; baseUrl: string }
  | { type: "DOWNLOAD_TINYASR_MODELS"; baseUrl: string }
  | { type: "DOWNLOAD_PACK"; url: string }
  | { type: "MODEL_UPDATED" }
  | { type: "CLEAR_MODELS" }
  | { type: "CLEAR_ASR_MODELS" }
  | { type: "CLEAR_TINYASR_MODELS" }
  | { type: "RELEASE_MEMORY" }
  | { type: "CLEAR_CACHE" }
  | { type: "STATUS_UPDATE"; status: EngineStatus }
  | {
      type: "DETECT_PROGRESS";
      bvid: string;
      cid: string;
      pct: number;
      label: string;
    }
  | { type: "OFFSCREEN_PING" };

export type ContentMessage =
  | { type: "GET_PAGE_REPORT" }
  | { type: "SEEK_TO"; time: number }
  | { type: "REDETECT_CURRENT" };

export interface OffscreenResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface TokenWindow {
  ids: number[];
  cues: number[];
}

export interface WindowEncodeResult {
  windows: TokenWindow[];
  clsId: number;
  sepId: number;
  padId: number;
}
