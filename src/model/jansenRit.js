// Multi-frequency Jansen-Rit whole-brain model with inhibitory synaptic
// plasticity (ISP).
//
// Each region holds two Jansen-Rit columns sharing one pyramidal output:
// a slow column (alpha, ~10 Hz kinetics) and a fast column (gamma, ~40 Hz
// kinetics), mixed by `alphaMix`. Feedback inhibition onto pyramidal cells,
// C4, adapts so that pyramidal firing approaches a target rate rho. Regions
// are coupled through the structural connectivity matrix W scaled by the
// global coupling K.

export const CONSTANTS = Object.freeze({
  a1: 120, // slow column excitatory rate constant (1/s)
  b1: 60, // slow column inhibitory rate constant (1/s)
  a2: 660, // fast column excitatory rate constant (1/s)
  b2: 330, // fast column inhibitory rate constant (1/s)
  C: 135, // connectivity scaling constant
  e0: 2.5, // half max firing (Hz) -> max firing 5 Hz
  v0: 6, // firing threshold (mV)
  r: 0.56, // sigmoid slope (1/mV)
});

const K = CONSTANTS;
const A1 = (32.5 * K.a1) / 1000; // amplitude so that A*a is constant across columns
const B1 = (440 * K.b1) / 1000;
const A2 = (32.5 * K.a2) / 1000;
const B2 = (440 * K.b2) / 1000;
const C1 = K.C;
const C2 = 0.8 * K.C;
const C3 = 0.25 * K.C;
export const C4_INIT = 0.25 * K.C;
const C4_MAX = 0.9 * K.C;

function mulberry32(seed) {
  let s = (seed >>> 0) + 0x6d2b79f5;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal generator (Box-Muller, caches the second value). */
export function normalGenerator(seed) {
  const rand = mulberry32(seed);
  let spare = null;
  return () => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    const u = Math.max(rand(), 1e-12);
    const v = rand();
    const mag = Math.sqrt(-2 * Math.log(u));
    spare = mag * Math.sin(2 * Math.PI * v);
    return mag * Math.cos(2 * Math.PI * v);
  };
}

/**
 * Integrate the network.
 *
 * @param {object} cfg
 * @param {Float64Array[]} cfg.W      effective SC (already perturbed), n x n
 * @param {Float64Array} cfg.rho      per-region target firing rate (Hz)
 * @param {number} cfg.coupling       global coupling K
 * @param {number} cfg.drive          basal pyramidal input p (pulses/s)
 * @param {number} cfg.alphaMix       weight of the slow (alpha) column, 0..1
 * @param {number} cfg.noise          input noise intensity sigma
 * @param {boolean} cfg.plasticity    enable ISP on C4
 * @param {number} cfg.tau            ISP time constant (s)
 * @param {number} cfg.duration       recorded seconds
 * @param {number} cfg.burnIn         discarded seconds (ISP accelerated)
 * @param {number} cfg.seed           RNG seed
 * @param {number} [cfg.dt=0.0005]    integration step (s)
 * @param {number} [cfg.fs=250]       output sampling rate (Hz)
 * @param {number} [cfg.normStrength] coupling normaliser; defaults to the
 *                                    mean strength of the intact network
 */
export function simulate(cfg) {
  const W = cfg.W;
  const n = W.length;
  const dt = cfg.dt ?? 0.0005;
  const fs = cfg.fs ?? 250;
  const every = Math.max(1, Math.round(1 / (fs * dt)));
  const fsOut = 1 / (every * dt);
  const burnSteps = Math.round((cfg.burnIn ?? 4) / dt);
  const recSteps = Math.round(cfg.duration / dt);
  const nSamples = Math.floor(recSteps / every);
  const historyEvery = Math.max(1, Math.round(0.02 / dt)); // 50 Hz traces of firing/C4
  const nHistory = Math.floor((burnSteps + recSteps) / historyEvery);
  const gauss = normalGenerator(cfg.seed ?? 1);
  const am = cfg.alphaMix;
  const gm = 1 - am;
  const sqrtDt = Math.sqrt(dt);
  const noiseA1 = A1 * K.a1 * cfg.noise * sqrtDt;
  const noiseA2 = A2 * K.a2 * cfg.noise * sqrtDt;
  const kC = cfg.coupling * K.C / Math.max(1e-6, cfg.normStrength ?? 1);
  const rho = cfg.rho;

  // Dense row-major copy of W for a tight inner loop.
  const Wf = new Float64Array(n * n);
  for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) Wf[i * n + j] = W[i][j];

  // State: slow column (y0..y5), fast column (y6..y11), C4.
  const y0 = new Float64Array(n), y1 = new Float64Array(n), y2 = new Float64Array(n);
  const y3 = new Float64Array(n), y4 = new Float64Array(n), y5 = new Float64Array(n);
  const y6 = new Float64Array(n), y7 = new Float64Array(n), y8 = new Float64Array(n);
  const y9 = new Float64Array(n), y10 = new Float64Array(n), y11 = new Float64Array(n);
  const c4 = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const j = () => 1 + 0.05 * gauss();
    y0[i] = 0.13 * j(); y1[i] = 0.17 * j(); y2[i] = 0.34 * j();
    y6[i] = 0.13 * j(); y7[i] = 0.17 * j(); y8[i] = 0.34 * j();
    y4[i] = 3.07 * j(); y5[i] = 2.96 * j(); y10[i] = 3.07 * j(); y11[i] = 2.96 * j();
    c4[i] = C4_INIT;
  }

  const fr = new Float64Array(n);
  const x0 = new Float64Array(n);
  const eeg = Array.from({ length: n }, () => new Float32Array(nSamples));
  const firingHistory = new Float32Array(nHistory);
  const c4History = new Float32Array(nHistory);
  const meanFiring = new Float64Array(n);
  const meanC4 = new Float64Array(n);
  let sample = 0;
  let hist = 0;
  let recCount = 0;
  let diverged = false;
  const total = burnSteps + recSteps;
  const r = K.r;
  const v0 = K.v0;
  const twoE0 = 2 * K.e0;
  const tauFast = cfg.tauFast ?? 0.02;

  for (let step = 1; step <= total; step += 1) {
    const burning = step <= burnSteps;
    // Annealed plasticity during burn-in: C4 first converges quickly towards
    // its equilibrium (tau = tauFast), then the time constant is ramped
    // geometrically to the requested tau so the recording starts settled.
    let tau = cfg.tau;
    if (burning) {
      const phase = step / burnSteps;
      tau = phase < 0.6 ? Math.min(tauFast, cfg.tau) : Math.min(cfg.tau, tauFast * Math.pow(cfg.tau / tauFast, (phase - 0.6) / 0.4));
    }
    const plastic = cfg.plasticity ? 1 / tau : 0;

    for (let i = 0; i < n; i += 1) {
      x0[i] = am * y0[i] + gm * y6[i];
      const v = am * (y1[i] - y2[i]) + gm * (y7[i] - y8[i]);
      fr[i] = twoE0 / (1 + Math.exp(r * (v0 - v)));
    }

    for (let i = 0; i < n; i += 1) {
      let net = 0;
      const row = i * n;
      for (let j = 0; j < n; j += 1) net += Wf[row + j] * fr[j];
      const sC1 = twoE0 / (1 + Math.exp(r * (v0 - C1 * x0[i])));
      const sC3 = twoE0 / (1 + Math.exp(r * (v0 - C3 * x0[i])));
      const inp = cfg.drive + C2 * sC1 + kC * net;
      const inh = c4[i] * sC3;

      const d3 = A1 * K.a1 * fr[i] - 2 * K.a1 * y3[i] - K.a1 * K.a1 * y0[i];
      const d4 = A1 * K.a1 * inp - 2 * K.a1 * y4[i] - K.a1 * K.a1 * y1[i];
      const d5 = B1 * K.b1 * inh - 2 * K.b1 * y5[i] - K.b1 * K.b1 * y2[i];
      const d9 = A2 * K.a2 * fr[i] - 2 * K.a2 * y9[i] - K.a2 * K.a2 * y6[i];
      const d10 = A2 * K.a2 * inp - 2 * K.a2 * y10[i] - K.a2 * K.a2 * y7[i];
      const d11 = B2 * K.b2 * inh - 2 * K.b2 * y11[i] - K.b2 * K.b2 * y8[i];

      y0[i] += dt * y3[i]; y1[i] += dt * y4[i]; y2[i] += dt * y5[i];
      y6[i] += dt * y9[i]; y7[i] += dt * y10[i]; y8[i] += dt * y11[i];
      y3[i] += dt * d3;
      y4[i] += dt * d4 + noiseA1 * gauss();
      y5[i] += dt * d5;
      y9[i] += dt * d9;
      y10[i] += dt * d10 + noiseA2 * gauss();
      y11[i] += dt * d11;

      if (plastic) {
        const dc = sC3 * (fr[i] - rho[i]) * plastic;
        c4[i] = Math.min(C4_MAX, Math.max(0, c4[i] + dt * dc));
      }
    }

    if (step % historyEvery === 0 && hist < nHistory) {
      let f = 0;
      let c = 0;
      for (let i = 0; i < n; i += 1) {
        f += fr[i];
        c += c4[i];
      }
      firingHistory[hist] = f / n;
      c4History[hist] = c / n;
      hist += 1;
    }

    if (!burning) {
      for (let i = 0; i < n; i += 1) {
        meanFiring[i] += fr[i];
        meanC4[i] += c4[i];
      }
      recCount += 1;
      if ((step - burnSteps) % every === 0 && sample < nSamples) {
        for (let i = 0; i < n; i += 1) {
          const v = am * (y1[i] - y2[i]) + gm * (y7[i] - y8[i]);
          eeg[i][sample] = v;
          if (!Number.isFinite(v)) diverged = true;
        }
        sample += 1;
      }
    }
  }

  for (let i = 0; i < n; i += 1) {
    meanFiring[i] /= Math.max(1, recCount);
    meanC4[i] /= Math.max(1, recCount);
  }

  return {
    eeg,
    fs: fsOut,
    firingHistory,
    c4History,
    historyFs: 1 / (historyEvery * dt),
    burnIn: burnSteps * dt,
    meanFiring,
    meanC4,
    diverged,
  };
}
