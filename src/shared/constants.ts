import type { ExtensionSettings, PresetConfig, PresetId } from "./types";

export const MODEL_VERSION = "mmbert-small-v5-pruned";
export const MODEL_FILENAME = "model.fp16.onnx";
export const TOKENIZER_FILENAME = "tokenizer.json";

export const OPFS_DIR_NAME = "bsb-models-v5-pruned";

export const ASR_MODEL_FILENAME = "model.fp16.onnx";
export const ASR_TOKENS_FILENAME = "tokens.txt";
export const ASR_CMVN_FILENAME = "cmvn.json";
export const ASR_OPFS_DIR_NAME = "bsb-asr-sensevoice-fp16";

export const TINYASR_MODEL_FILENAME = "zh.tzf.gz";
export const TINYASR_VAD_FILENAME = "silero_vad.onnx.gz";
export const TINYASR_OPFS_DIR_NAME = "bsb-asr-tinyasr-zh";

// 闲时自动卸载模型释放内存/显存（毫秒）
export const IDLE_UNLOAD_MMBERT_MS = 120_000; // 2 分钟
export const IDLE_UNLOAD_ASR_MS = 60_000; // 1 分钟

export const MAX_LEN = 1024;
export const STRIDE = 128;
export const SEQ_BUCKETS = [256, 512, 768, 1024] as const;

export const TITLE_MAX_CHARS = 48;
export const TITLE_MAX_TOKENS = 64;

// 严格对齐训练时 tokenizer 映射，严禁使用 config.json 的 cls_token_id=1
export const SPECIAL_TOKENS = {
  clsId: 2, // <bos>
  sepId: 1, // <eos>
  padId: 0, // <pad>
} as const;

export const PRESETS: Record<PresetId, PresetConfig> = {
  balanced: {
    id: "balanced",
    label: "均衡",
    desc: "综合最佳 (sF1 0.9107)",
    threshold: 0.70,
    highThreshold: 0.80,
    mergeGap: 8.0,
    minDur: 8.0,
  },
  steady: {
    id: "steady",
    label: "稳健",
    desc: "平衡漏抓与误杀 (sP 94.31%)",
    threshold: 0.50,
    highThreshold: 0.90,
    mergeGap: 12.0,
    minDur: 8.0,
  },
  strict: {
    id: "strict",
    label: "严谨",
    desc: "宁漏勿误 (sP 94.71%)",
    threshold: 0.50,
    highThreshold: 0.95,
    mergeGap: 12.0,
    minDur: 8.0,
  },
};

export const PRESET_LIST: PresetConfig[] = [
  PRESETS.balanced,
  PRESETS.steady,
  PRESETS.strict,
];

/**
 * 远程模型基础 URL（目录需包含 model.fp16.onnx 与 tokenizer.json）。
 * 默认指向 Hugging Face 模型仓。
 */
export const DEFAULT_MODEL_BASE_URL =
  "https://huggingface.co/LuoRogers/bilisponsorcut-mmbert-small/resolve/main";

export const DEFAULT_SETTINGS: ExtensionSettings = {
  enabled: true,
  autoSkip: true,
  showBar: true,
  asrFallback: true,
  asrEngine: "auto",
  preset: "balanced",
  modelBaseUrl: DEFAULT_MODEL_BASE_URL,
  asrBaseUrl: "",
  tinyasrBaseUrl: "",
  packUrl: "",
  skipEndOffsetSec: 0,
  toastDurationMs: 4000,
  minSubtitleLines: 5,
  jpFilterEnabled: false,
  jpKanaRatioThreshold: 0.15,
  customPostProcessEnabled: false,
  customThreshold: 0.75,
  customMergeGap: 8.0,
  customMinDur: 8.0,
  asrLanguage: 3,
  asrChunkSec: 15,
  asrYieldMs: 50,
  asrWithItn: true,
  mmbertYieldMs: 20,
  idleUnloadMmbertSec: 120,
  idleUnloadAsrSec: 60,
};

export const SETTINGS_STORAGE_KEY = "bsb_ai_settings_v1";
export const STATS_STORAGE_KEY = "bsb_ai_stats_v1";
export const META_STORAGE_KEY = "bsb_ai_model_meta_v1";
export const CACHE_DB_NAME = "bsb_ai_prob_cache_v1";
export const CACHE_STORE_NAME = "infer_cache";
export const CACHE_DB_VERSION = 1;
