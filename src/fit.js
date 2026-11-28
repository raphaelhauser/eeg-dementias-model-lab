// Fit model parameters to an empirical spectrum (and optionally alpha FC)
// with the cross-entropy method: sample candidates around a Gaussian in
// normalised parameter space, keep the elite, refit the Gaussian, repeat.
import { PARAMS } from "./model/params.js";
import { interpolatePsd, relativePsd } from "./analysis/spectral.js";

export const FITTABLE = ["rho", "coupling", "integrity", "alphaMix", "noise", "drive", "eiShift", "severity"];

export function normalise(key, value) {
  const d = PARAMS[key];
  return (value - d.min) / (d.max - d.min);
}

export function denormalise(key, u) {
  const d = PARAMS[key];
  const v = d.min + Math.min(1, Math.max(0, u)) * (d.max - d.min);
  return Number((Math.round(v / d.step) * d.step).toFixed(6));
}

/**
 * Spectral distance: mean squared difference of log10 relative power over
 * [fmin, fmax]. Both spectra are normalised to unit power on the model grid.
 */
export function spectralLoss(modelPsd, targetPsd, { fmin = 2, fmax = 40 } = {}) {
  const grid = [];
  for (let k = 0; k < modelPsd.freqs.length; k += 1) {
    const f = modelPsd.freqs[k];
    if (f >= fmin && f <= fmax) grid.push(k);
  }
  const freqs = grid.map((k) => modelPsd.freqs[k]);
  const m = relativePsd({ freqs, power: Float64Array.from(grid, (k) => modelPsd.power[k]), df: modelPsd.df });
  const t = relativePsd(interpolatePsd(targetPsd, freqs));
  let s = 0;
  for (let i = 0; i < freqs.length; i += 1) {
    const d = Math.log10(m.power[i] + 1e-12) - Math.log10(t.power[i] + 1e-12);
    s += d * d;
  }
  return s / Math.max(1, freqs.length);
}

function gaussianSampler(seed) {
  let s = seed >>> 0 || 1;
  const rand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(Math.max(rand(), 1e-12))) * Math.cos(2 * Math.PI * rand());
}

/**
 * @param {object} cfg
 * @param {string[]} cfg.keys           parameters to fit
 * @param {object} cfg.start            starting parameter set (full)
 * @param {function} cfg.evaluateBatch  async (paramSets[]) => losses[]
 * @param {number} [cfg.population=16]
 * @param {number} [cfg.generations=6]
 * @param {number} [cfg.eliteFraction=0.25]
 * @param {function} [cfg.onProgress]   ({generation, best, bestParams, history})
 * @param {function} [cfg.shouldStop]
 */
export async function crossEntropyFit(cfg) {
  const { keys, start, evaluateBatch } = cfg;
  const population = cfg.population ?? 16;
  const generations = cfg.generations ?? 6;
  const nElite = Math.max(2, Math.round(population * (cfg.eliteFraction ?? 0.25)));
  const gauss = gaussianSampler(cfg.seed ?? 12345);
  let mean = keys.map((k) => normalise(k, start[k]));
  let sd = keys.map(() => cfg.initialSd ?? 0.25);
  let best = { loss: Infinity, params: { ...start } };
  const history = [];

  for (let g = 0; g < generations; g += 1) {
    if (cfg.shouldStop?.()) break;
    const candidates = [];
    for (let i = 0; i < population; i += 1) {
      // Always re-evaluate the current mean as the first candidate.
      const u = mean.map((m, j) => (i === 0 ? m : Math.min(1, Math.max(0, m + sd[j] * gauss()))));
      const params = { ...start };
      keys.forEach((k, j) => {
        params[k] = denormalise(k, u[j]);
      });
      candidates.push({ u, params });
    }
    const losses = await evaluateBatch(candidates.map((c) => c.params));
    candidates.forEach((c, i) => {
      c.loss = Number.isFinite(losses[i]) ? losses[i] : Infinity;
    });
    candidates.sort((a, b) => a.loss - b.loss);
    if (candidates[0].loss < best.loss) best = { loss: candidates[0].loss, params: candidates[0].params };
    const elite = candidates.slice(0, nElite);
    const newMean = keys.map((_, j) => elite.reduce((s, c) => s + c.u[j], 0) / nElite);
    const newSd = keys.map((_, j) => Math.sqrt(elite.reduce((s, c) => s + (c.u[j] - newMean[j]) ** 2, 0) / nElite));
    mean = mean.map((m, j) => 0.3 * m + 0.7 * newMean[j]);
    sd = sd.map((s, j) => Math.max(0.02, 0.3 * s + 0.7 * newSd[j]));
    history.push({ generation: g + 1, best: best.loss, generationBest: candidates[0].loss, median: candidates[Math.floor(population / 2)].loss });
    cfg.onProgress?.({ generation: g + 1, generations, best: best.loss, bestParams: best.params, history });
  }
  return { ...best, history };
}
