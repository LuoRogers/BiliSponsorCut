import type { SubtitleLine } from "../shared/types";

const BV_RE = /(BV[0-9A-Za-z]{10})/;

export interface PageVideoInfo {
  bvid: string;
  cid: string;
  title: string;
  duration: number;
}

function getPageNumber(): number {
  const url = new URL(location.href);
  return Math.max(1, parseInt(url.searchParams.get("p") || "1", 10) || 1);
}

/**
 * 解析当前 B 站播放页的视频信息。
 * 注意：Content Script 处于 Isolated World，无法直接读页面 JS 的 __INITIAL_STATE__，
 * 且 B 站 SPA 切视频不会刷新 __INITIAL_STATE__，因此直接走公开 view API 最稳妥且零串台。
 */
export function getCurrentBvidFromUrl(): string {
  const url = new URL(location.href);
  const m = url.pathname.match(BV_RE) || url.search.match(BV_RE);
  return m ? m[1] : "";
}

export async function fetchVideoMeta(bvid: string): Promise<PageVideoInfo | null> {
  if (!bvid) return null;
  const resp = await fetch(
    `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
    { credentials: "include" }
  );
  if (!resp.ok) return null;
  const json = (await resp.json()) as {
    code?: number;
    data?: {
      bvid?: string;
      cid?: number;
      title?: string;
      duration?: number;
      pages?: Array<{ cid?: number; part?: string; duration?: number }>;
    };
  };
  const data = json?.data;
  if (!data || data.bvid !== bvid) return null;

  const pNum = getPageNumber();
  let cid = data.cid ? String(data.cid) : "";
  let title = data.title ? String(data.title) : "";
  let duration = Number(data.duration) || 0;

  if (Array.isArray(data.pages) && data.pages.length >= pNum) {
    const pg = data.pages[pNum - 1];
    if (pg) {
      if (pg.cid) cid = String(pg.cid);
      if (pg.part && data.pages.length > 1) {
        title = `${title} ${pg.part}`.trim();
      }
      if (pg.duration) duration = Number(pg.duration) || duration;
    }
  }

  const video = document.querySelector("video");
  if (video && Number.isFinite(video.duration) && video.duration > 0) {
    duration = video.duration;
  }

  return cid ? { bvid, cid, title, duration } : null;
}

function rankSubtitle(sub: { lan?: string }): number {
  const lan = String(sub.lan || "").toLowerCase();
  if (lan === "zh-cn") return 0;
  if (lan.includes("zh") && !lan.startsWith("ai-")) return 1;
  if (lan === "ai-zh") return 2;
  if (lan.includes("zh")) return 3;
  return 9;
}

export async function fetchBiliSubtitle(
  bvid: string,
  cid: string
): Promise<{ lang: string; lines: SubtitleLine[] }> {
  const url = `https://api.bilibili.com/x/player/wbi/v2?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}`;
  const resp = await fetch(url, { credentials: "include" });
  if (!resp.ok) {
    throw new Error(`player/wbi/v2 HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as {
    data?: {
      subtitle?: {
        subtitles?: Array<{ lan?: string; subtitle_url?: string }>;
      };
    };
  };
  const subs = json?.data?.subtitle?.subtitles;
  if (!Array.isArray(subs) || subs.length === 0) {
    return { lang: "", lines: [] };
  }

  const sorted = [...subs].sort((a, b) => rankSubtitle(a) - rankSubtitle(b));
  const chosen = sorted[0];
  let subUrl = String(chosen.subtitle_url || "");
  if (!subUrl) return { lang: "", lines: [] };
  if (subUrl.startsWith("//")) subUrl = "https:" + subUrl;

  const subResp = await fetch(subUrl);
  if (!subResp.ok) {
    throw new Error(`subtitle HTTP ${subResp.status}`);
  }
  const subJson = (await subResp.json()) as {
    body?: Array<{ from?: number; to?: number; content?: string }>;
  };
  const body = subJson?.body ?? [];
  const lines: SubtitleLine[] = [];

  for (const item of body) {
    const text = String(item.content || "").trim();
    if (!text) continue;
    const start = Math.max(0, Number(item.from) || 0);
    const end = Math.max(start, Number(item.to) || start);
    lines.push({ start, end, text });
  }

  return { lang: String(chosen.lan || ""), lines };
}

function isPcdnUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return lower.includes("mcdn") || lower.includes("pcdn") || lower.includes("szbdyd");
}

/**
 * 获取 B 站 DASH 纯音频流候选 URL 列表（低码率优先、官方 CDN 优先、避开 mcdn/pcdn/szbdyd）
 */
export async function fetchBiliAudioUrls(
  bvid: string,
  cid: string
): Promise<string[]> {
  const url = `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&fnval=16&qn=16&fourk=0`;
  const resp = await fetch(url, { credentials: "include" });
  if (!resp.ok) return [];
  const json = (await resp.json()) as {
    data?: {
      dash?: {
        audio?: Array<{
          bandwidth?: number;
          baseUrl?: string;
          base_url?: string;
          backupUrl?: string[];
          backup_url?: string[];
        }>;
      };
    };
  };
  const audios = json?.data?.dash?.audio;
  if (!Array.isArray(audios) || audios.length === 0) return [];

  const sorted = [...audios].sort(
    (a, b) => (Number(a.bandwidth) || 0) - (Number(b.bandwidth) || 0)
  );

  const seen = new Set<string>();
  const official: string[] = [];
  const pcdn: string[] = [];

  for (const item of sorted) {
    const raw: string[] = [];
    if (item.baseUrl) raw.push(String(item.baseUrl));
    if (item.base_url) raw.push(String(item.base_url));
    if (Array.isArray(item.backupUrl)) raw.push(...item.backupUrl.map(String));
    if (Array.isArray(item.backup_url)) raw.push(...item.backup_url.map(String));

    for (const u of raw) {
      if (!u || seen.has(u)) continue;
      seen.add(u);
      if (isPcdnUrl(u)) {
        pcdn.push(u);
      } else {
        official.push(u);
      }
    }
  }

  return [...official, ...pcdn];
}
