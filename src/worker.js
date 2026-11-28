// Module worker: runs simulations and analyses off the main thread.
import { runModel, analyzeSignals, summarize } from "./pipeline.js";
import { relativePsd } from "./analysis/spectral.js";

function decimate(channels, fs, maxFs = 500) {
  const factor = Math.max(1, Math.floor(fs / maxFs));
  if (factor === 1) return { channels, fs };
  // Block averaging acts as a crude anti-alias filter before downsampling.
  const out = channels.map((ch) => {
    const n = Math.floor(ch.length / factor);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      let s = 0;
      for (let k = 0; k < factor; k += 1) s += ch[i * factor + k];
      y[i] = s / factor;
    }
    return y;
  });
  return { channels: out, fs: fs / factor };
}

/** Strip a full model result down to what the UI renders (keeps transfers small). */
function packResult(r) {
  return {
    params: r.params,
    summary: r.summary,
    firing: r.firing,
    analysis: r.analysis,
    net: { W: r.net.W, intact: r.net.intact, rho: r.net.rho, vulnerability: r.net.vulnerability, summary: r.net.summary, intactSummary: r.net.intactSummary },
    sim: {
      eeg: r.sim.eeg,
      fs: r.sim.fs,
      firingHistory: r.sim.firingHistory,
      c4History: r.sim.c4History,
      historyFs: r.sim.historyFs,
      burnIn: r.sim.burnIn,
      diverged: r.sim.diverged,
    },
  };
}

self.onmessage = (event) => {
  const { id, type, payload } = event.data;
  try {
    let result;
    if (type === "run") {
      const t0 = performance.now();
      result = packResult(runModel(payload.params, payload.network, payload.options));
      result.elapsed = performance.now() - t0;
    } else if (type === "evaluate") {
      // Lightweight run for sweeps and fitting.
      const r = runModel(payload.params, payload.network, { ...payload.options, skipMc: payload.options?.skipMc ?? true });
      const rel = relativePsd(r.analysis.psd);
      result = { summary: r.summary, psd: { freqs: rel.freqs, power: rel.power } };
    } else if (type === "analyze") {
      const { channels, fs } = decimate(payload.channels, payload.fs);
      const analysis = analyzeSignals(channels, fs, payload.options ?? {});
      result = { analysis, summary: summarize(analysis), fs };
    } else {
      throw new Error(`Unknown task type ${type}`);
    }
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error?.message ?? error) });
  }
};
