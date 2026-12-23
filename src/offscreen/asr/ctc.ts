export interface TokenStamp {
  token: string;
  time: number; // seconds
}

export interface SubtitleLine {
  start: number;
  end: number;
  text: string;
}

const STRONG_PUNCT = new Set(["。", "！", "？", "!", "?"]);
const WEAK_PUNCT = new Set(["，", ",", "；", ";", "：", ":"]);
const META_TAG_RE = /<\|[^|]*\|>/g;

/**
 * 解析 sherpa-onnx tokens.txt（每行: "<token> <id>"）
 */
export function parseTokensTxt(raw: string): string[] {
  const tokens: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sp = trimmed.lastIndexOf(" ");
    if (sp < 0) continue;
    const tok = trimmed.slice(0, sp);
    const id = Number(trimmed.slice(sp + 1));
    if (Number.isFinite(id) && id >= 0) {
      tokens[id] = tok;
    }
  }
  return tokens;
}

/**
 * CTC Greedy Decode + 帧级时间戳（SenseVoice LFR n=6 × 10ms = 0.06s/帧）
 * 注意：前 4 帧是语言/情感/事件/ITN 提示 token（由模型输出），跳过 <|> 标签
 */
export function ctcGreedyDecode(
  logits: Float32Array,
  numFrames: number,
  vocabSize: number,
  tokens: string[],
  offsetSec = 0,
  frameDurationSec = 0.06,
  blankId = 0,
  skipPrefixFrames = 4
): { text: string; stamps: TokenStamp[] } {
  const stamps: TokenStamp[] = [];
  let prevId = -1;

  for (let t = 0; t < numFrames; t++) {
    const base = t * vocabSize;
    let bestId = 0;
    let bestVal = logits[base];
    for (let v = 1; v < vocabSize; v++) {
      const val = logits[base + v];
      if (val > bestVal) {
        bestVal = val;
        bestId = v;
      }
    }

    if (bestId !== blankId && bestId !== prevId) {
      const rawTok = tokens[bestId] ?? "";
      if (t >= skipPrefixFrames || !META_TAG_RE.test(rawTok)) {
        const cleanTok = rawTok.replace(META_TAG_RE, "").replace(/▁/g, " ");
        if (cleanTok) {
          const ts = offsetSec + Math.max(0, t - skipPrefixFrames) * frameDurationSec;
          stamps.push({ token: cleanTok, time: ts });
        }
      }
    }
    prevId = bestId;
  }

  return {
    text: stamps.map((s) => s.token).join("").trim(),
    stamps,
  };
}

/**
 * 将 token 时间戳序列切分为适合 mmbert-small-v5-pruned 的 3-7 秒字幕行
 * 直接对齐 cnb-asr-worker/batch_worker.py:_split_long_segment
 */
export function stampsToSubtitleLines(
  stamps: TokenStamp[],
  chunkEndSec: number
): SubtitleLine[] {
  if (stamps.length === 0) return [];

  const out: SubtitleLine[] = [];
  let buf: string[] = [];
  let curStart: number | null = null;

  for (let i = 0; i < stamps.length; i++) {
    const { token, time } = stamps[i];
    if (curStart === null) curStart = time;
    buf.push(token);

    const curText = buf.join("").trim();
    const curDur = time - curStart;
    const lastCh = token.trim().slice(-1);

    const shouldCut =
      (STRONG_PUNCT.has(lastCh) && (curText.length >= 6 || curDur >= 2.2)) ||
      (WEAK_PUNCT.has(lastCh) && (curText.length >= 18 || curDur >= 4.8)) ||
      (curText.length >= 38 && curDur >= 5.5);

    if (shouldCut && curText) {
      const nextTime = i + 1 < stamps.length ? stamps[i + 1].time : chunkEndSec;
      out.push({
        start: Math.round(curStart * 1000) / 1000,
        end: Math.round(Math.max(curStart + 0.1, Math.min(chunkEndSec, nextTime)) * 1000) / 1000,
        text: curText,
      });
      buf = [];
      curStart = null;
    }
  }

  const rem = buf.join("").trim();
  if (rem) {
    const absS = curStart ?? stamps[0].time;
    if (out.length > 0 && rem.length < 5) {
      out[out.length - 1].text = (out[out.length - 1].text + rem).trim();
      out[out.length - 1].end = Math.round(Math.max(out[out.length - 1].end, chunkEndSec) * 1000) / 1000;
    } else {
      out.push({
        start: Math.round(absS * 1000) / 1000,
        end: Math.round(Math.max(absS + 0.1, chunkEndSec) * 1000) / 1000,
        text: rem,
      });
    }
  }

  return out;
}
