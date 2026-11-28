// End-to-end pipeline: parameters -> network -> simulation -> EEG biomarkers.
// Pure functions, usable from Web Workers, Node scripts and tests.
import {
  REGIONS, atrophyVector, buildDefaultConnectome, perturbConnectome, meanStrength, graphSummary,
} from "./model/connectome.js";
import { simulate } from "./model/jansenRit.js";
import { sanitizeParams } from "./model/params.js";
import { BANDS, welch, averagePsd, spectralBiomarkers, peakFrequency, bandPowers } from "./analysis/spectral.js";
import { bandAnalytic, measureSeries, staticFc, meanOffDiagonal, nodeStrength, metaconnectivity } from "./analysis/connectivity.js";

const DEFAULT_SC = buildDefaultConnectome();

/**
 * Resolve the effective network for a parameter set.
 * @param {object} params sanitised parameters
 * @param {object} [network] optional custom network { regions, sc, custom }
 */
export function prepareNetwork(params, network = null) {
  const regions = network?.regions ?? REGIONS;
  const sc = network?.sc ?? DEFAULT_SC;
  const usesDefaultRegions = !network?.regions;
  const patternKey = !usesDefaultRegions && params.pattern !== "custom" && params.pattern !== "uniform" ? "none" : params.pattern;
  const vulnerability = atrophyVector(patternKey, regions, network?.customVulnerability ?? null);
  const W = perturbConnectome(sc, { integrity: params.integrity, severity: params.severity, vulnerability });
  const rho = Float64Array.from(vulnerability, (v) => Math.max(0.3, Math.min(4.8, params.rho + params.eiShift * v)));
  return { regions, intact: sc, W, rho, vulnerability, normStrength: meanStrength(sc), summary: graphSummary(W), intactSummary: graphSummary(sc) };
}

export function runSimulation(params, network = null, { burnIn = 8, dt = 0.0005, fs = 250 } = {}) {
  const p = sanitizeParams(params);
  const net = prepareNetwork(p, network);
  const sim = simulate({
    W: net.W,
    rho: net.rho,
    coupling: p.coupling,
    drive: p.drive,
    alphaMix: p.alphaMix,
    noise: p.noise,
    plasticity: p.plasticity,
    tau: p.tau,
    duration: p.duration,
    burnIn,
    seed: p.seed,
    dt,
    fs,
    normStrength: net.normStrength,
  });
  return { params: p, net, sim };
}

/**
 * Analyse multichannel signals (simulated or imported) into the same set of
 * EEG biomarkers.
 * @param {Float32Array[]|Float64Array[]} signals channels x samples
 * @param {number} fs sampling rate
 * @param {object} opts { fcMeasure, mcWindow, mcStep, bands, skipMc }
 */
export function analyzeSignals(signals, fs, opts = {}) {
  const measure = opts.fcMeasure ?? "aec";
  const bandsToRun = opts.bands ?? BANDS;
  const regionPsd = signals.map((s) => welch(s, fs));
  const psd = averagePsd(regionPsd);
  const spectral = spectralBiomarkers(psd);
  const regional = regionPsd.map((p) => {
    const bp = bandPowers(p);
    const rel = Object.fromEntries(bp.map((b) => [b.id, b.relative]));
    return { peakFrequency: peakFrequency(p), relative: rel, thetaAlpha: rel.theta / Math.max(1e-12, rel.alpha) };
  });

  const fc = {};
  for (const band of bandsToRun) {
    const analytic = bandAnalytic(signals, fs, band);
    const series = measureSeries(analytic, measure);
    const matrix = staticFc(series, measure);
    const entry = { matrix, mean: meanOffDiagonal(matrix), strength: nodeStrength(matrix) };
    if (!opts.skipMc) {
      entry.mc = metaconnectivity(series, fs, measure, { windowSec: opts.mcWindow ?? 2, stepSec: opts.mcStep ?? 0.5 });
    }
    fc[band.id] = entry;
  }
  return { psd, regionPsd, spectral, regional, fc, fs, channels: signals.length, seconds: signals[0].length / fs };
}

/** Run + analyse a parameter set. */
export function runModel(params, network = null, options = {}) {
  const { params: p, net, sim } = runSimulation(params, network, options);
  const analysis = analyzeSignals(sim.eeg, sim.fs, { fcMeasure: p.fcMeasure, mcWindow: p.mcWindow, mcStep: p.mcStep, skipMc: options.skipMc, bands: options.bands });
  const firing = { mean: mean(sim.meanFiring), perRegion: sim.meanFiring, c4: mean(sim.meanC4), c4PerRegion: sim.meanC4, target: mean(net.rho) };
  return { params: p, net, sim, analysis, firing, summary: summarize(analysis, firing, sim) };
}

function mean(arr) {
  let s = 0;
  for (const v of arr) s += v;
  return s / Math.max(1, arr.length);
}

/** Flat dictionary of headline metrics (used for tables, sweeps, fitting). */
export function summarize(analysis, firing = null, sim = null) {
  const s = analysis.spectral;
  const out = {
    peakFrequency: s.peakFrequency,
    centroid: s.centroid,
    slowingRatio: s.slowingRatio,
    thetaAlphaRatio: s.thetaAlphaRatio,
    entropy: s.entropy,
  };
  for (const b of BANDS) out[`rel_${b.id}`] = s.relative[b.id];
  for (const [band, entry] of Object.entries(analysis.fc)) {
    out[`fc_${band}`] = entry.mean;
    if (entry.mc) {
      out[`visc_${band}`] = entry.mc.viscosity;
      out[`vratio_${band}`] = entry.mc.viscosityRatio;
    }
  }
  if (firing) {
    out.firing = firing.mean;
    out.c4 = firing.c4;
    out.firingError = firing.mean - firing.target;
  }
  if (sim) out.diverged = sim.diverged ? 1 : 0;
  return out;
}

export const METRICS = {
  peakFrequency: { label: "Peak frequency", unit: "Hz", digits: 2, help: "Dominant spectral peak in 4–14 Hz (posterior dominant rhythm). Slows in Alzheimer's disease." },
  centroid: { label: "Spectral centroid 4–14 Hz", unit: "Hz", digits: 2, help: "Power-weighted mean frequency in 4–14 Hz; a robust alternative to the peak." },
  slowingRatio: { label: "Slowing ratio (δ+θ)/(α+β)", unit: "", digits: 2, help: "Classic EEG-slowing index; rises in Alzheimer's disease." },
  thetaAlphaRatio: { label: "θ/α ratio", unit: "", digits: 2, help: "Relative theta over relative alpha power." },
  entropy: { label: "Spectral entropy", unit: "", digits: 3, help: "Flatness of the spectrum (0 = single peak, 1 = white)." },
  rel_delta: { label: "Relative δ", unit: "%", digits: 1, scale: 100, help: "Share of 1–45 Hz power in 1–4 Hz." },
  rel_theta: { label: "Relative θ", unit: "%", digits: 1, scale: 100, help: "Share of 1–45 Hz power in 4–8 Hz." },
  rel_alpha: { label: "Relative α", unit: "%", digits: 1, scale: 100, help: "Share of 1–45 Hz power in 8–13 Hz." },
  rel_beta: { label: "Relative β", unit: "%", digits: 1, scale: 100, help: "Share of 1–45 Hz power in 13–30 Hz." },
  rel_gamma: { label: "Relative γ", unit: "%", digits: 1, scale: 100, help: "Share of 1–45 Hz power in 30–45 Hz." },
  firing: { label: "Mean firing", unit: "Hz", digits: 2, help: "Mean pyramidal firing rate after burn-in." },
  c4: { label: "Feedback inhibition C4", unit: "", digits: 1, help: "Mean plastic inhibitory gain after burn-in." },
  firingError: { label: "Firing − target", unit: "Hz", digits: 2, help: "How far firing sits from the plasticity set point." },
};

const BAND_NOTES = {
  fc: { alpha: "; typically reduced in Alzheimer's disease" },
  visc: { beta: "; reported higher in AD and bvFTD (Coronel-Oliveros et al., 2024)" },
};
for (const b of BANDS) {
  METRICS[`fc_${b.id}`] = { label: `Mean FC ${b.symbol}`, unit: "", digits: 3, help: `Mean pairwise ${b.name.toLowerCase()}-band functional connectivity${BAND_NOTES.fc[b.id] ?? ""}.` };
  METRICS[`visc_${b.id}`] = { label: `Viscosity ${b.symbol}`, unit: "", digits: 4, help: `Mean |negative metaconnectivity| in ${b.name.toLowerCase()} (Coronel-Oliveros et al., 2024 definition, normalised by edge pairs)${BAND_NOTES.visc[b.id] ?? ""}.` };
  METRICS[`vratio_${b.id}`] = { label: `Viscosity ratio ${b.symbol}`, unit: "", digits: 2, help: `${b.name} viscosity divided by a circular-shift surrogate. ≈1: edge dynamics no more coordinated than chance (viscous); <1: organised co-fluctuation.` };
}

export function formatMetric(key, value) {
  const m = METRICS[key];
  if (value === undefined || value === null || Number.isNaN(value)) return "—";
  if (!m) return Number(value).toFixed(3);
  const v = value * (m.scale ?? 1);
  return `${v.toFixed(m.digits)}${m.unit && m.unit !== "%" ? ` ${m.unit}` : m.unit}`;
}

export { BANDS, REGIONS };
