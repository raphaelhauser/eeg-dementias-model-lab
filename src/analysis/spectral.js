// Spectral analysis: Welch PSD, band powers and EEG-slowing biomarkers.
import { fft, nextPow2 } from "./fft.js";

export const BANDS = [
  { id: "delta", symbol: "δ", name: "Delta", min: 1, max: 4 },
  { id: "theta", symbol: "θ", name: "Theta", min: 4, max: 8 },
  { id: "alpha", symbol: "α", name: "Alpha", min: 8, max: 13 },
  { id: "beta", symbol: "β", name: "Beta", min: 13, max: 30 },
  { id: "gamma", symbol: "γ", name: "Gamma", min: 30, max: 45 },
];

export const PSD_RANGE = [1, 45];

export function detrendMean(x) {
  let m = 0;
  for (let i = 0; i < x.length; i += 1) m += x[i];
  m /= Math.max(1, x.length);
  const out = new Float64Array(x.length);
  for (let i = 0; i < x.length; i += 1) out[i] = x[i] - m;
  return out;
}

/**
 * Welch power spectral density (one-sided, Hann window, 50% overlap).
 * Returns { freqs, power } restricted to [fmin, fmax].
 */
export function welch(x, fs, { windowSec = 4, fmin = PSD_RANGE[0], fmax = PSD_RANGE[1] } = {}) {
  const sig = detrendMean(x);
  let win = Math.min(sig.length, Math.round(windowSec * fs));
  win = Math.max(16, win);
  const nfft = nextPow2(win);
  const hop = Math.max(1, Math.floor(win / 2));
  const w = new Float64Array(win);
  let wss = 0;
  for (let i = 0; i < win; i += 1) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (win - 1));
    wss += w[i] * w[i];
  }
  const acc = new Float64Array(nfft / 2 + 1);
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  let segments = 0;
  for (let start = 0; start + win <= sig.length; start += hop) {
    re.fill(0);
    im.fill(0);
    // Remove each segment's own mean before windowing.
    let m = 0;
    for (let i = 0; i < win; i += 1) m += sig[start + i];
    m /= win;
    for (let i = 0; i < win; i += 1) re[i] = (sig[start + i] - m) * w[i];
    fft(re, im);
    for (let k = 0; k <= nfft / 2; k += 1) acc[k] += re[k] * re[k] + im[k] * im[k];
    segments += 1;
  }
  const df = fs / nfft;
  const freqs = [];
  const power = [];
  for (let k = 0; k <= nfft / 2; k += 1) {
    const f = k * df;
    if (f < fmin || f > fmax) continue;
    const scale = (k === 0 || k === nfft / 2 ? 1 : 2) / (fs * wss * Math.max(1, segments));
    freqs.push(f);
    power.push(acc[k] * scale);
  }
  return { freqs: Float64Array.from(freqs), power: Float64Array.from(power), df };
}

/** Average several PSDs that share a frequency axis. */
export function averagePsd(psds) {
  const power = new Float64Array(psds[0].power.length);
  for (const p of psds) for (let k = 0; k < power.length; k += 1) power[k] += p.power[k] / psds.length;
  return { freqs: psds[0].freqs, power, df: psds[0].df };
}

/** Absolute and relative band power from a PSD (trapezoid-free bin sum). */
export function bandPowers(psd) {
  let total = 0;
  const out = BANDS.map((b) => ({ ...b, power: 0 }));
  for (let k = 0; k < psd.freqs.length; k += 1) {
    const f = psd.freqs[k];
    if (f < PSD_RANGE[0] || f >= PSD_RANGE[1]) continue;
    total += psd.power[k];
    const band = out.find((b) => f >= b.min && f < b.max);
    if (band) band.power += psd.power[k];
  }
  for (const b of out) b.relative = total > 0 ? b.power / total : 0;
  return out;
}

/**
 * Dominant peak frequency within [fmin, fmax], refined by parabolic
 * interpolation on the log spectrum. The 4-14 Hz default captures the
 * posterior dominant rhythm even when it slows into theta.
 */
export function peakFrequency(psd, fmin = 4, fmax = 14) {
  let best = -1;
  let bestP = -Infinity;
  for (let k = 0; k < psd.freqs.length; k += 1) {
    const f = psd.freqs[k];
    if (f < fmin || f > fmax) continue;
    if (psd.power[k] > bestP) {
      bestP = psd.power[k];
      best = k;
    }
  }
  if (best < 0) return NaN;
  if (best > 0 && best < psd.freqs.length - 1) {
    const a = Math.log(psd.power[best - 1] + 1e-30);
    const b = Math.log(psd.power[best] + 1e-30);
    const c = Math.log(psd.power[best + 1] + 1e-30);
    const denom = a - 2 * b + c;
    const shift = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
    if (Math.abs(shift) <= 1) return psd.freqs[best] + shift * psd.df;
  }
  return psd.freqs[best];
}

/** Spectral centroid ("individual alpha frequency" style) in a range. */
export function spectralCentroid(psd, fmin = 4, fmax = 14) {
  let num = 0;
  let den = 0;
  for (let k = 0; k < psd.freqs.length; k += 1) {
    const f = psd.freqs[k];
    if (f < fmin || f > fmax) continue;
    num += f * psd.power[k];
    den += psd.power[k];
  }
  return den > 0 ? num / den : NaN;
}

/** Normalised spectral entropy over the PSD range (0..1). */
export function spectralEntropy(psd) {
  let total = 0;
  for (const p of psd.power) total += p;
  if (total <= 0) return 0;
  let h = 0;
  for (const p of psd.power) {
    const q = p / total;
    if (q > 0) h -= q * Math.log(q);
  }
  return h / Math.log(psd.power.length);
}

/** Summary biomarkers of EEG slowing computed from a PSD. */
export function spectralBiomarkers(psd) {
  const bands = bandPowers(psd);
  const rel = Object.fromEntries(bands.map((b) => [b.id, b.relative]));
  return {
    bands,
    relative: rel,
    peakFrequency: peakFrequency(psd),
    centroid: spectralCentroid(psd),
    thetaAlphaRatio: rel.theta / Math.max(1e-12, rel.alpha),
    slowingRatio: (rel.delta + rel.theta) / Math.max(1e-12, rel.alpha + rel.beta),
    entropy: spectralEntropy(psd),
  };
}

/** Resample an arbitrary PSD onto a target frequency grid (linear). */
export function interpolatePsd(source, freqs) {
  const out = new Float64Array(freqs.length);
  let j = 0;
  for (let k = 0; k < freqs.length; k += 1) {
    const f = freqs[k];
    while (j < source.freqs.length - 2 && source.freqs[j + 1] < f) j += 1;
    const f0 = source.freqs[j];
    const f1 = source.freqs[j + 1] ?? f0;
    const t = f1 > f0 ? Math.min(1, Math.max(0, (f - f0) / (f1 - f0))) : 0;
    out[k] = source.power[j] * (1 - t) + (source.power[j + 1] ?? source.power[j]) * t;
  }
  return { freqs: Float64Array.from(freqs), power: out, df: freqs[1] - freqs[0] };
}

/** Normalise a PSD to unit total power within the PSD range. */
export function relativePsd(psd) {
  let total = 0;
  for (let k = 0; k < psd.freqs.length; k += 1) total += psd.power[k];
  const power = psd.power.map((p) => (total > 0 ? p / total : 0));
  return { freqs: psd.freqs, power: Float64Array.from(power), df: psd.df };
}
