import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  STATS_STORAGE_KEY,
} from "./constants";
import type { ExtensionSettings, LocalStats } from "./types";

const DEFAULT_STATS: LocalStats = {
  totalVideos: 0,
  sponsorVideos: 0,
  totalSegments: 0,
  totalSkips: 0,
  totalSavedSeconds: 0,
};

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
    packUrl:
      typeof raw?.packUrl === "string"
        ? raw.packUrl.trim()
        : DEFAULT_SETTINGS.packUrl,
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
  if (typeof next.packUrl === "string") {
    next.packUrl = next.packUrl.trim();
  }
  await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: next });
  return next;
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
    totalSavedSeconds: Math.round(
      (cur.totalSavedSeconds + (delta.totalSavedSeconds ?? 0)) * 10
    ) / 10,
  };
  await chrome.storage.local.set({ [STATS_STORAGE_KEY]: next });
  return next;
}

export async function resetStats(): Promise<LocalStats> {
  await chrome.storage.local.set({ [STATS_STORAGE_KEY]: DEFAULT_STATS });
  return { ...DEFAULT_STATS };
}
