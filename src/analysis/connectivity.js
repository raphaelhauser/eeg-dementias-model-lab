// Band-limited functional connectivity, dynamic FC and metaconnectivity.
import { fft, nextPow2 } from "./fft.js";

/**
 * Zero-phase band-pass via FFT with raised-cosine transition bands, returning
 * the analytic signal (real part = filtered signal, |z| = amplitude envelope,
 * arg z = instantaneous phase). Edges of the record are mirrored to reduce
 * wrap-around artefacts.
 */
export function analyticBand(x, fs, fmin, fmax, { transition = 1 } = {}) {
  const n = x.length;
  const pad = Math.min(n, Math.round(fs * 1));
  const total = n + 2 * pad;
  const nfft = nextPow2(total);
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  let mean = 0;
  for (let i = 0; i < n; i += 1) mean += x[i];
  mean /= Math.max(1, n);
  for (let i = 0; i < total; i += 1) {
    let k = i - pad;
    if (k < 0) k = -k;
    if (k >= n) k = 2 * n - k - 2;
    re[i] = x[Math.max(0, Math.min(n - 1, k))] - mean;
  }
  fft(re, im);
  const df = fs / nfft;
  for (let k = 0; k < nfft; k += 1) {
    if (k > nfft / 2) {
      re[k] = 0;
      im[k] = 0;
      continue;
    }
    const f = k * df;
    let g = 0;
    if (f >= fmin && f <= fmax) g = 1;
    else if (f > fmin - transition && f < fmin) g = 0.5 - 0.5 * Math.cos((Math.PI * (f - (fmin - transition))) / transition);
    else if (f > fmax && f < fmax + transition) g = 0.5 + 0.5 * Math.cos((Math.PI * (f - fmax)) / transition);
    const h = k === 0 || k === nfft / 2 ? 1 : 2; // analytic signal
    re[k] *= g * h;
    im[k] *= g * h;
  }
  fft(re, im, true);
  const outRe = new Float32Array(n);
  const outIm = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    outRe[i] = re[i + pad] / nfft;
    outIm[i] = im[i + pad] / nfft;
  }
  return { re: outRe, im: outIm };
}

function lcg(seed) {
  let x = (seed >>> 0) || 1;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 4294967296;
  };
}

/** Per-region band signals for every channel. */
export function bandAnalytic(signals, fs, band) {
  return signals.map((s) => analyticBand(s, fs, band.min, band.max));
}

function pearsonSegment(a, b, start, end) {
  let ma = 0;
  let mb = 0;
  const len = end - start;
  for (let t = start; t < end; t += 1) {
    ma += a[t];
    mb += b[t];
  }
  ma /= len;
  mb /= len;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let t = start; t < end; t += 1) {
    const da = a[t] - ma;
    const db = b[t] - mb;
    cov += da * db;
    va += da * da;
    vb += db * db;
  }
  return cov / Math.sqrt(Math.max(1e-24, va * vb));
}

/** Precompute the per-region series that a measure correlates. */
export function measureSeries(analytic, measure) {
  if (measure === "plv") {
    return analytic.map(({ re, im }) => {
      const phase = new Float32Array(re.length);
      for (let t = 0; t < re.length; t += 1) phase[t] = Math.atan2(im[t], re[t]);
      return phase;
    });
  }
  if (measure === "corr") return analytic.map(({ re }) => re);
  // Amplitude envelope correlation (default)
  return analytic.map(({ re, im }) => {
    const env = new Float32Array(re.length);
    for (let t = 0; t < re.length; t += 1) env[t] = Math.hypot(re[t], im[t]);
    return env;
  });
}

function pairValue(series, i, j, start, end, measure) {
  if (measure === "plv") {
    let c = 0;
    let s = 0;
    const a = series[i];
    const b = series[j];
    for (let t = start; t < end; t += 1) {
      const d = a[t] - b[t];
      c += Math.cos(d);
      s += Math.sin(d);
    }
    return Math.hypot(c, s) / (end - start);
  }
  return pearsonSegment(series[i], series[j], start, end);
}

/** Static FC matrix (n x n Float32 rows) over the whole record. */
export function staticFc(series, measure) {
  const n = series.length;
  const len = series[0].length;
  const fc = Array.from({ length: n }, () => new Float32Array(n));
  for (let i = 0; i < n; i += 1) {
    fc[i][i] = 1;
    for (let j = i + 1; j < n; j += 1) {
      const v = pairValue(series, i, j, 0, len, measure);
      fc[i][j] = v;
      fc[j][i] = v;
    }
  }
  return fc;
}

export function meanOffDiagonal(m) {
  let s = 0;
  let c = 0;
  for (let i = 0; i < m.length; i += 1) {
    for (let j = i + 1; j < m.length; j += 1) {
      s += m[i][j];
      c += 1;
    }
  }
  return c ? s / c : 0;
}

/** Node strength (mean FC with all other regions). */
export function nodeStrength(m) {
  const n = m.length;
  return Float32Array.from({ length: n }, (_, i) => {
    let s = 0;
    for (let j = 0; j < n; j += 1) if (j !== i) s += m[i][j];
    return s / Math.max(1, n - 1);
  });
}

/**
 * Sliding-window FC -> edge time series -> metaconnectivity (MC).
 *
 * MC[e1][e2] is the Pearson correlation between the time courses of FC edges
 * e1 and e2. Viscosity follows Coronel-Oliveros et al. (2024): the absolute
 * sum of the negative MC values. We report it both as the raw sum over the
 * upper triangle and normalised by the number of edge pairs, so values are
 * comparable across network sizes.
 */
export function metaconnectivity(series, fs, measure, { windowSec = 2, stepSec = 0.5, keepMatrix = true, maxEdgesForMatrix = 600 } = {}) {
  const n = series.length;
  const len = series[0].length;
  const win = Math.max(8, Math.round(windowSec * fs));
  const step = Math.max(1, Math.round(stepSec * fs));
  const starts = [];
  for (let s = 0; s + win <= len; s += step) starts.push(s);
  const T = starts.length;
  const edges = [];
  for (let i = 0; i < n; i += 1) for (let j = i + 1; j < n; j += 1) edges.push([i, j]);
  const E = edges.length;
  if (T < 4 || E < 2) {
    return { windows: T, edges: E, viscosity: NaN, viscositySum: NaN, nullViscosity: NaN, viscosityRatio: NaN, negativeFraction: NaN, mc: null, fcd: null, edgeVariability: NaN };
  }

  // Raw edge time series (E x T).
  const Z = Array.from({ length: E }, () => new Float64Array(T));
  for (let e = 0; e < E; e += 1) {
    const [i, j] = edges[e];
    for (let t = 0; t < T; t += 1) Z[e][t] = pairValue(series, i, j, starts[t], starts[t] + win, measure);
  }

  // FCD: similarity of whole FC patterns between windows (computed on raw
  // edge values, each window centred across edges).
  const fcd = Array.from({ length: T }, () => new Float32Array(T));
  const colMean = new Float64Array(T);
  const colNorm = new Float64Array(T);
  for (let t = 0; t < T; t += 1) {
    let m = 0;
    for (let e = 0; e < E; e += 1) m += Z[e][t];
    m /= E;
    colMean[t] = m;
    let v = 0;
    for (let e = 0; e < E; e += 1) v += (Z[e][t] - m) ** 2;
    colNorm[t] = Math.sqrt(v) || 1e-12;
  }
  for (let a = 0; a < T; a += 1) {
    fcd[a][a] = 1;
    for (let b = a + 1; b < T; b += 1) {
      let s = 0;
      for (let e = 0; e < E; e += 1) s += (Z[e][a] - colMean[a]) * (Z[e][b] - colMean[b]);
      const r = s / (colNorm[a] * colNorm[b]);
      fcd[a][b] = r;
      fcd[b][a] = r;
    }
  }

  // z-score each edge time course.
  let variability = 0;
  for (let e = 0; e < E; e += 1) {
    const z = Z[e];
    let m = 0;
    for (let t = 0; t < T; t += 1) m += z[t];
    m /= T;
    let v = 0;
    for (let t = 0; t < T; t += 1) {
      z[t] -= m;
      v += z[t] * z[t];
    }
    const sd = Math.sqrt(v / T);
    variability += sd;
    const inv = sd > 1e-12 ? 1 / sd : 0;
    for (let t = 0; t < T; t += 1) z[t] *= inv;
  }

  const storeMc = keepMatrix && E <= maxEdgesForMatrix;
  const mc = storeMc ? Array.from({ length: E }, () => new Float32Array(E)) : null;
  let negSum = 0;
  let negCount = 0;
  const pairs = (E * (E - 1)) / 2;
  for (let a = 0; a < E; a += 1) {
    const za = Z[a];
    if (mc) mc[a][a] = 1;
    for (let b = a + 1; b < E; b += 1) {
      const zb = Z[b];
      let s = 0;
      for (let t = 0; t < T; t += 1) s += za[t] * zb[t];
      const r = s / T;
      if (r < 0) {
        negSum -= r;
        negCount += 1;
      }
      if (mc) {
        mc[a][b] = r;
        mc[b][a] = r;
      }
    }
  }

  // Surrogate null: circularly shift every edge time course by an
  // independent random lag. This keeps each edge's autocorrelation (which
  // inflates chance correlations between overlapping windows) but destroys
  // genuine co-fluctuation between edges. viscosityRatio = observed / null:
  // ~1 means edge dynamics are no more coordinated than chance ("viscous",
  // uncoordinated); < 1 means edges co-fluctuate in organised meta-modules.
  let nullSum = 0;
  const rand = lcg(T * 7919 + E);
  const shifted = Z.map((z) => {
    const lag = 1 + Math.floor(rand() * (T - 1));
    const out = new Float64Array(T);
    for (let t = 0; t < T; t += 1) out[t] = z[(t + lag) % T];
    return out;
  });
  for (let a = 0; a < E; a += 1) {
    const za = shifted[a];
    for (let b = a + 1; b < E; b += 1) {
      const zb = shifted[b];
      let s = 0;
      for (let t = 0; t < T; t += 1) s += za[t] * zb[t];
      if (s < 0) nullSum -= s / T;
    }
  }
  const nullViscosity = nullSum / pairs;

  return {
    windows: T,
    edges: E,
    edgeList: edges,
    nullViscosity,
    viscosityRatio: nullViscosity > 0 ? negSum / pairs / nullViscosity : NaN,
    viscositySum: negSum,
    viscosity: negSum / pairs,
    negativeFraction: negCount / pairs,
    edgeVariability: variability / E,
    mc,
    fcd,
  };
}
