import {
  MAX_LEN,
  SEQ_BUCKETS,
  SPECIAL_TOKENS,
  STRIDE,
  TITLE_MAX_CHARS,
  TITLE_MAX_TOKENS,
} from "./constants";
import type {
  PresetConfig,
  SponsorSegment,
  SubtitleLine,
  TimeProb,
  TokenWindow,
} from "./types";

export type EncodeFn = (text: string) => number[];

export function pickSeqBucket(rawLen: number): number {
  for (const b of SEQ_BUCKETS) {
    if (rawLen <= b) return b;
  }
  return MAX_LEN;
}

/**
 * 严格对齐 Python app.py:_build_windows
 */
export function buildWindows(
  title: string,
  lines: SubtitleLine[],
  encode: EncodeFn,
  clsId: number = SPECIAL_TOKENS.clsId,
  sepId: number = SPECIAL_TOKENS.sepId
): TokenWindow[] {
  const cleanTitle = (title || "").trim().slice(0, TITLE_MAX_CHARS);
  const titleIds = cleanTitle
    ? encode(`标题:${cleanTitle}`).slice(0, TITLE_MAX_TOKENS)
    : [];
  const prefixIds =
    titleIds.length > 0 ? [clsId, ...titleIds, sepId] : [clsId];
  const bodyBudget = Math.max(64, MAX_LEN - prefixIds.length - 1);

  const cueToks: number[][] = [];
  const cueOrigIdx: number[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    let ids = encode(lines[idx].text);
    if (ids.length === 0) continue;
    if (ids.length > bodyBudget) {
      ids = ids.slice(0, bodyBudget);
    }
    cueToks.push(ids);
    cueOrigIdx.push(idx);
  }

  if (cueToks.length === 0) {
    return [];
  }

  const windows: TokenWindow[] = [];
  const stepBudget = Math.max(32, bodyBudget - STRIDE);
  let start = 0;
  const n = cueToks.length;

  while (start < n) {
    const bodyIds: number[] = [];
    const bodyCues: number[] = [];
    let end = start;

    while (end < n) {
      const ids = cueToks[end];
      const need = ids.length + (bodyIds.length > 0 ? 1 : 0);
      if (bodyIds.length > 0 && bodyIds.length + need > bodyBudget) {
        break;
      }
      if (bodyIds.length > 0) {
        bodyIds.push(sepId);
        bodyCues.push(-1);
      }
      for (let k = 0; k < ids.length; k++) {
        bodyIds.push(ids[k]);
        bodyCues.push(cueOrigIdx[end]);
      }
      end += 1;
    }

    const winIds = [...prefixIds, ...bodyIds, sepId];
    const winCues = new Array<number>(prefixIds.length)
      .fill(-1)
      .concat(bodyCues, [-1]);
    windows.push({ ids: winIds, cues: winCues });

    if (end >= n) break;

    let acc = 0;
    let nxt = start + 1;
    while (nxt < end && acc < stepBudget) {
      acc += cueToks[nxt - 1].length + 1;
      nxt += 1;
    }
    start = Math.max(start + 1, nxt - 1);
  }

  return windows;
}

/**
 * 构造固定长度分桶的 BigInt64Array 输入张量
 */
export function padWindowToBucket(
  ids: number[],
  padId: number = SPECIAL_TOKENS.padId
): { inputIds: BigInt64Array; attentionMask: BigInt64Array; bucketLen: number } {
  const bucketLen = pickSeqBucket(ids.length);
  const inputIds = new BigInt64Array(bucketLen);
  const attentionMask = new BigInt64Array(bucketLen);

  if (padId !== 0) {
    inputIds.fill(BigInt(padId));
  }
  const n = Math.min(ids.length, bucketLen);
  for (let i = 0; i < n; i++) {
    inputIds[i] = BigInt(ids[i]);
    attentionMask[i] = 1n;
  }
  return { inputIds, attentionMask, bucketLen };
}

/**
 * 对单窗口 [seqLen, 2] 的 logits 做数值稳定 softmax，返回每个 token 的 p_ad (第 1 维)
 */
export function logitsToAdProbs(
  logits: Float32Array,
  validLen: number
): Float32Array {
  const out = new Float32Array(validLen);
  for (let i = 0; i < validLen; i++) {
    const l0 = logits[i * 2];
    const l1 = logits[i * 2 + 1];
    const mx = l0 > l1 ? l0 : l1;
    const e0 = Math.exp(l0 - mx);
    const e1 = Math.exp(l1 - mx);
    out[i] = e1 / (e0 + e1);
  }
  return out;
}

/**
 * Bidirectional Max-Margin 跨窗口聚合
 * 与 Python app.py:_infer_probs 中聚合逻辑保持完全一致
 */
export function aggregateWindowProbs(
  lineCount: number,
  windowResults: Array<{ cues: number[]; probs: Float32Array }>
): number[] {
  const bestMargin = new Int32Array(lineCount).fill(-1);
  const bestProb = new Float64Array(lineCount);

  for (const { cues, probs } of windowResults) {
    const nt = cues.length;
    const sums = new Map<number, [number, number]>();
    const margins = new Map<number, number>();

    for (let ti = 0; ti < nt; ti++) {
      const cid = cues[ti];
      if (cid < 0 || cid >= lineCount) continue;
      const mg = Math.min(ti, nt - 1 - ti);
      const p = probs[ti];
      const prev = sums.get(cid);
      if (!prev) {
        sums.set(cid, [p, 1]);
        margins.set(cid, mg);
      } else {
        prev[0] += p;
        prev[1] += 1;
        if (mg > (margins.get(cid) ?? -1)) {
          margins.set(cid, mg);
        }
      }
    }

    for (const [cid, [ps, cnt]] of sums.entries()) {
      const mg = margins.get(cid) ?? 0;
      if (mg > bestMargin[cid]) {
        bestMargin[cid] = mg;
        bestProb[cid] = ps / cnt;
      }
    }
  }

  const out: number[] = new Array(lineCount);
  for (let i = 0; i < lineCount; i++) {
    out[i] = bestMargin[i] >= 0 ? Math.round(bestProb[i] * 10000) / 10000 : 0;
  }
  return out;
}

/**
 * 后处理：行级概率 -> 商单片段（零重推实时重算）
 */
export function mergeProbsToSegments(
  timesProbs: TimeProb[],
  preset: Pick<PresetConfig, "threshold" | "highThreshold" | "mergeGap" | "minDur">
): SponsorSegment[] {
  const { threshold, mergeGap, minDur } = preset;
  const highThreshold = preset.highThreshold ?? threshold;
  const raw: Array<{ start: number; end: number; probs: number[] }> = [];
  let cur: { start: number; end: number; probs: number[] } | null = null;

  for (const [st, ed, p] of timesProbs) {
    if (p >= threshold) {
      if (!cur) {
        cur = { start: st, end: ed, probs: [p] };
      } else if (st - cur.end <= mergeGap) {
        cur.end = Math.max(cur.end, ed);
        cur.probs.push(p);
      } else {
        raw.push(cur);
        cur = { start: st, end: ed, probs: [p] };
      }
    } else if (cur && st - cur.end > mergeGap) {
      raw.push(cur);
      cur = null;
    }
  }
  if (cur) {
    raw.push(cur);
  }

  const segments: SponsorSegment[] = [];
  for (const item of raw) {
    if (item.end - item.start < minDur) continue;
    const sum = item.probs.reduce((a, b) => a + b, 0);
    const maxProb = item.probs.reduce((a, b) => (b > a ? b : a), 0);
    if (maxProb < highThreshold) continue;
    segments.push({
      segment: [
        Math.round(item.start * 1000) / 1000,
        Math.round(item.end * 1000) / 1000,
      ],
      category: "sponsor",
      actionType: "skip",
      confidence: Math.round((sum / item.probs.length) * 10000) / 10000,
      maxProb: Math.round(maxProb * 10000) / 10000,
      source: "ai-webgpu",
    });
  }
  return segments;
}
