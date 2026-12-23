export interface CmvnParams {
  negMean: Float32Array;
  invStddev: Float32Array;
  lfrM: number;
  lfrN: number;
}

const SAMPLE_RATE = 16000;
const FRAME_LEN = 400; // 25ms
const FRAME_SHIFT = 160; // 10ms
const FFT_SIZE = 512;
const NUM_MEL_BINS = 80;
const LOW_FREQ = 20;
const HIGH_FREQ = SAMPLE_RATE / 2; // 8000
const PREEMPH = 0.97;
const EPS = 1.1920929e-7; // float32 epsilon (matches Kaldi)

function melScale(freq: number): number {
  return 1127.0 * Math.log(1.0 + freq / 700.0);
}

/**
 * 预计算 Hamming 窗（periodic=false，与 FunASR/Kaldi 一致）
 */
function buildHammingWindow(len: number): Float32Array {
  const win = new Float32Array(len);
  const a = (2 * Math.PI) / (len - 1);
  for (let i = 0; i < len; i++) {
    win[i] = 0.54 - 0.46 * Math.cos(a * i);
  }
  return win;
}

/**
 * 预计算 Kaldi 风格三角 Mel 滤波器组（80 x (FFT_SIZE/2 + 1)）
 */
function buildMelFilterbank(): Float32Array[] {
  const numBins = FFT_SIZE / 2;
  const fftBinWidth = SAMPLE_RATE / FFT_SIZE;
  const melLow = melScale(LOW_FREQ);
  const melHigh = melScale(HIGH_FREQ);
  const melDelta = (melHigh - melLow) / (NUM_MEL_BINS + 1);

  const banks: Float32Array[] = [];
  for (let m = 0; m < NUM_MEL_BINS; m++) {
    const leftMel = melLow + m * melDelta;
    const centerMel = melLow + (m + 1) * melDelta;
    const rightMel = melLow + (m + 2) * melDelta;
    const row = new Float32Array(numBins + 1);
    for (let k = 0; k < numBins; k++) {
      const mel = melScale(fftBinWidth * k);
      const up = (mel - leftMel) / (centerMel - leftMel);
      const down = (rightMel - mel) / (rightMel - centerMel);
      const v = Math.min(up, down);
      row[k] = v > 0 ? v : 0;
    }
    banks.push(row);
  }
  return banks;
}

/**
 * 原地基-2 Cooley-Tukey 复数 FFT（长度必须为 2 的幂）
 */
function fftInPlace(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  // 位反转重排
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j |= bit;
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const angle = (-2 * Math.PI) / size;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const uIdx = start + k;
        const vIdx = uIdx + half;
        const tRe = wRe * re[vIdx] - wIm * im[vIdx];
        const tIm = wRe * im[vIdx] + wIm * re[vIdx];
        re[vIdx] = re[uIdx] - tRe;
        im[vIdx] = im[uIdx] - tIm;
        re[uIdx] += tRe;
        im[uIdx] += tIm;
        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }
}

const HAMMING_WINDOW = buildHammingWindow(FRAME_LEN);
const MEL_BANKS = buildMelFilterbank();

/**
 * 16kHz Float32Array (WebAudio [-1, 1] 范围) -> 80维 log-Mel FBank [T, 80]
 * 严格对齐 sherpa-onnx / kaldi-native-fbank SenseVoice 配置（normalize_samples=0）
 */
export function computeFbank(pcmNorm: Float32Array): {
  data: Float32Array;
  numFrames: number;
} {
  if (pcmNorm.length < FRAME_LEN) {
    return { data: new Float32Array(0), numFrames: 0 };
  }

  const numFrames = 1 + Math.floor((pcmNorm.length - FRAME_LEN) / FRAME_SHIFT);
  const out = new Float32Array(numFrames * NUM_MEL_BINS);
  const frame = new Float32Array(FRAME_LEN);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const power = new Float32Array(FFT_SIZE / 2 + 1);

  for (let f = 0; f < numFrames; f++) {
    const start = f * FRAME_SHIFT;
    let sum = 0;
    for (let i = 0; i < FRAME_LEN; i++) {
      // sherpa-onnx SenseVoice normalize_samples = 0 -> [-32768, 32767]
      const s = pcmNorm[start + i] * 32768.0;
      frame[i] = s;
      sum += s;
    }

    // Remove DC offset
    const mean = sum / FRAME_LEN;
    for (let i = 0; i < FRAME_LEN; i++) {
      frame[i] -= mean;
    }

    // Preemphasis + Hamming window
    re.fill(0);
    im.fill(0);
    for (let i = FRAME_LEN - 1; i > 0; i--) {
      re[i] = (frame[i] - PREEMPH * frame[i - 1]) * HAMMING_WINDOW[i];
    }
    re[0] = (frame[0] - PREEMPH * frame[0]) * HAMMING_WINDOW[0];

    fftInPlace(re, im);

    const half = FFT_SIZE / 2;
    for (let k = 0; k <= half; k++) {
      power[k] = re[k] * re[k] + im[k] * im[k];
    }

    const rowOffset = f * NUM_MEL_BINS;
    for (let m = 0; m < NUM_MEL_BINS; m++) {
      const bank = MEL_BANKS[m];
      let melEnergy = 0;
      for (let k = 0; k < half; k++) {
        melEnergy += power[k] * bank[k];
      }
      out[rowOffset + m] = Math.log(Math.max(melEnergy, EPS));
    }
  }

  return { data: out, numFrames };
}

/**
 * LFR 拼接 (m=7, n=6) + CMVN 归一化
 * 输出形状: [T_lfr, m * 80] (默认 [T_lfr, 560])
 */
export function applyLfrAndCmvn(
  fbank: Float32Array,
  numFrames: number,
  cmvn: CmvnParams
): { data: Float32Array; lfrFrames: number; featDim: number } {
  const { lfrM, lfrN, negMean, invStddev } = cmvn;
  const featDim = lfrM * NUM_MEL_BINS;
  if (numFrames <= 0) {
    return { data: new Float32Array(0), lfrFrames: 0, featDim };
  }

  const leftPad = Math.floor((lfrM - 1) / 2); // 3
  const lfrFrames = Math.ceil(numFrames / lfrN);
  const out = new Float32Array(lfrFrames * featDim);

  for (let i = 0; i < lfrFrames; i++) {
    const outBase = i * featDim;
    for (let j = 0; j < lfrM; j++) {
      let srcFrame = i * lfrN + j - leftPad;
      if (srcFrame < 0) srcFrame = 0;
      if (srcFrame >= numFrames) srcFrame = numFrames - 1;
      const srcBase = srcFrame * NUM_MEL_BINS;
      const dstBase = outBase + j * NUM_MEL_BINS;
      for (let k = 0; k < NUM_MEL_BINS; k++) {
        const idx = j * NUM_MEL_BINS + k;
        out[dstBase + k] = (fbank[srcBase + k] + negMean[idx]) * invStddev[idx];
      }
    }
  }

  return { data: out, lfrFrames, featDim };
}

/**
 * 端到端特征提取：16kHz Float32Array [-1, 1] -> [T_lfr, 560]
 */
export function extractSenseVoiceFeatures(
  pcmNorm: Float32Array,
  cmvn: CmvnParams
): { data: Float32Array; lfrFrames: number; featDim: number } {
  const { data: fbank, numFrames } = computeFbank(pcmNorm);
  return applyLfrAndCmvn(fbank, numFrames, cmvn);
}
