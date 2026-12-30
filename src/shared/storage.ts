import { DEFAULT_SETTINGS, PRESETS, SETTINGS_STORAGE_KEY, STATS_STORAGE_KEY } from "./constants";
import type { ExtensionSettings, LocalStats, PresetConfig } from "./types";

const DEFAULT_STATS: LocalStats = {
  totalVideos: 0,
  sponsorVideos: 0,
  totalSegments: 0,
  totalSkips: 0,
  totalSavedSeconds: 0,
};

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function getActivePostProcessConfig(
  settings: ExtensionSettings
): Pick<PresetConfig, "threshold" | "mergeGap" | "minDur"> {
  if (settings.customPostProcessEnabled) {
    return {
      threshold: settings.customThreshold,
      mergeGap: settings.customMergeGap,
      minDur: settings.customMinDur,
    };
  }
  const p = PRESETS[settings.preset] ?? PRESETS.balanced;
  return {
    threshold: p.threshold,
    mergeGap: p.mergeGap,
    minDur: p.minDur,
  };
}

export async function getSettings(): Promise<ExtensionSettings> {
  const res = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
  const raw = res[SETTINGS_STORAGE_KEY] as Partial<ExtensionSettings> | undefined;
  return {
    enabled:
      typeof raw?.enabled === "boolean" ? raw.enabled : DEFAULT_SETTINGS.enabled,
    autoSkip:
      typeof raw?.autoSkip === "boolean" ? raw.autoSkip : DEFAULT_SETTINGS.autoSkip,
    showBar:
      typeof raw?.showBar === "boolean" ? raw.showBar : DEFAULT_SETTINGS.showBar,
    asrFallback:
      typeof raw?.asrFallback === "boolean"
        ? raw.asrFallback
        : DEFAULT_SETTINGS.asrFallback,
    asrEngine:
      raw?.asrEngine === "sensevoice" || raw?.asrEngine === "tinyasr" || raw?.asrEngine === "auto"
        ? raw.asrEngine
        : DEFAULT_SETTINGS.asrEngine,
    preset:
      raw?.preset === "balanced" || raw?.preset === "steady" || raw?.preset === "strict"
        ? raw.preset
        : DEFAULT_SETTINGS.preset,
    modelBaseUrl:
      typeof raw?.modelBaseUrl === "string"
        ? raw.modelBaseUrl.trim().replace(/\/+$/, "")
        : DEFAULT_SETTINGS.modelBaseUrl,
    asrBaseUrl:
      typeof raw?.asrBaseUrl === "string"
        ? raw.asrBaseUrl.trim().replace(/\/+$/, "")
        : DEFAULT_SETTINGS.asrBaseUrl,
    tinyasrBaseUrl:
      typeof raw?.tinyasrBaseUrl === "string"
        ? raw.tinyasrBaseUrl.trim().replace(/\/+$/, "")
        : DEFAULT_SETTINGS.tinyasrBaseUrl,
    packUrl:
      typeof raw?.packUrl === "string"
        ? raw.packUrl.trim()
        : DEFAULT_SETTINGS.packUrl,
    skipEndOffsetSec: clampNum(
      raw?.skipEndOffsetSec,
      -3,
      2,
      DEFAULT_SETTINGS.skipEndOffsetSec
    ),
    toastDurationMs: Math.round(
      clampNum(raw?.toastDurationMs, 1500, 10000, DEFAULT_SETTINGS.toastDurationMs)
    ),
    minSubtitleLines: Math.round(
      clampNum(raw?.minSubtitleLines, 1, 30, DEFAULT_SETTINGS.minSubtitleLines)
    ),
    jpFilterEnabled:
      typeof raw?.jpFilterEnabled === "boolean"
        ? raw.jpFilterEnabled
        : DEFAULT_SETTINGS.jpFilterEnabled,
    jpKanaRatioThreshold: clampNum(
      raw?.jpKanaRatioThreshold,
      0.05,
      0.5,
      DEFAULT_SETTINGS.jpKanaRatioThreshold
    ),
    customPostProcessEnabled:
      typeof raw?.customPostProcessEnabled === "boolean"
        ? raw.customPostProcessEnabled
        : DEFAULT_SETTINGS.customPostProcessEnabled,
    customThreshold: clampNum(
      raw?.customThreshold,
      0.3,
      0.99,
      DEFAULT_SETTINGS.customThreshold
    ),
    customMergeGap: clampNum(
      raw?.customMergeGap,
      0,
      30,
      DEFAULT_SETTINGS.customMergeGap
    ),
    customMinDur: clampNum(
      raw?.customMinDur,
      0,
      60,
      DEFAULT_SETTINGS.customMinDur
    ),
    asrLanguage: raw?.asrLanguage === 0 ? 0 : 3,
    asrChunkSec: Math.round(
      clampNum(raw?.asrChunkSec, 8, 30, DEFAULT_SETTINGS.asrChunkSec)
    ),
    asrYieldMs: Math.round(
      clampNum(raw?.asrYieldMs, 0, 200, DEFAULT_SETTINGS.asrYieldMs)
    ),
    asrWithItn:
      typeof raw?.asrWithItn === "boolean"
        ? raw.asrWithItn
        : DEFAULT_SETTINGS.asrWithItn,
    mmbertYieldMs: Math.round(
      clampNum(raw?.mmbertYieldMs, 0, 100, DEFAULT_SETTINGS.mmbertYieldMs)
    ),
    idleUnloadMmbertSec: Math.round(
      clampNum(raw?.idleUnloadMmbertSec, 10, 600, DEFAULT_SETTINGS.idleUnloadMmbertSec)
    ),
    idleUnloadAsrSec: Math.round(
      clampNum(raw?.idleUnloadAsrSec, 10, 600, DEFAULT_SETTINGS.idleUnloadAsrSec)
    ),
  };
}

export async function saveSettings(
  patch: Partial<ExtensionSettings>
): Promise<ExtensionSettings> {
  const cur = await getSettings();
  const next: ExtensionSettings = {
    ...cur,
    ...patch,
  };
  if (typeof next.modelBaseUrl === "string") {
    next.modelBaseUrl = next.modelBaseUrl.trim().replace(/\/+$/, "");
  }
  if (typeof next.asrBaseUrl === "string") {
    next.asrBaseUrl = next.asrBaseUrl.trim().replace(/\/+$/, "");
  }
  if (typeof next.tinyasrBaseUrl === "string") {
    next.tinyasrBaseUrl = next.tinyasrBaseUrl.trim().replace(/\/+$/, "");
  }
  if (typeof next.packUrl === "string") {
    next.packUrl = next.packUrl.trim();
  }
  await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: next });
  return next;
}

export async function resetSettings(): Promise<ExtensionSettings> {
  await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: DEFAULT_SETTINGS });
  return { ...DEFAULT_SETTINGS };
}

export async function getStats(): Promise<LocalStats> {
  const res = await chrome.storage.local.get(STATS_STORAGE_KEY);
  const raw = res[STATS_STORAGE_KEY] as Partial<LocalStats> | undefined;
  return {
    totalVideos: Number(raw?.totalVideos) || 0,
    sponsorVideos: Number(raw?.sponsorVideos) || 0,
    totalSegments: Number(raw?.totalSegments) || 0,
    totalSkips: Number(raw?.totalSkips) || 0,
    totalSavedSeconds: Number(raw?.totalSavedSeconds) || 0,
  };
}

export async function bumpStats(delta: Partial<LocalStats>): Promise<LocalStats> {
  const cur = await getStats();
  const next: LocalStats = {
    totalVideos: cur.totalVideos + (delta.totalVideos ?? 0),
    sponsorVideos: cur.sponsorVideos + (delta.sponsorVideos ?? 0),
    totalSegments: cur.totalSegments + (delta.totalSegments ?? 0),
    totalSkips: cur.totalSkips + (delta.totalSkips ?? 0),
    totalSavedSeconds:
      Math.round((cur.totalSavedSeconds + (delta.totalSavedSeconds ?? 0)) * 10) /
      10,
  };
  await chrome.storage.local.set({ [STATS_STORAGE_KEY]: next });
  return next;
}

export async function resetStats(): Promise<LocalStats> {
  await chrome.storage.local.set({ [STATS_STORAGE_KEY]: DEFAULT_STATS });
  return { ...DEFAULT_STATS };
}
