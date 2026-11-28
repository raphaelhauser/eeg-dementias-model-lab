// Single source of truth for model/analysis parameters: ranges, defaults,
// labels and explanations. The UI, URL state, sweeps and fitting all read it.

export const PARAMS = {
  // --- Mechanisms of neurodegeneration -----------------------------------
  integrity: {
    group: "disintegration", label: "Global SC integrity", min: 0.2, max: 1.2, step: 0.01, default: 1, unit: "×",
    help: "Multiplies every structural edge. Values below 1 model diffuse white-matter loss (global connectome disintegration).",
  },
  pattern: {
    group: "disintegration", label: "Regional pattern", type: "select", default: "none",
    options: { none: "None", ad: "Alzheimer-like (temporo-parietal)", bvftd: "bvFTD-like (fronto-insular)", uniform: "Uniform", custom: "Custom (click regions)" },
    help: "Topography used to target regional damage and E/I shifts. Patterns weight each region's vulnerability from 0 to 1.",
  },
  severity: {
    group: "disintegration", label: "Regional disintegration", min: 0, max: 1, step: 0.01, default: 0, unit: "",
    help: "Removes structural connections in proportion to each region's vulnerability: edge i–j is scaled by (1 − s·vᵢ)(1 − s·vⱼ).",
  },
  rho: {
    group: "ei", label: "Target firing ρ (global E/I)", min: 1.5, max: 4.8, step: 0.05, default: 4, unit: "Hz",
    help: "Set point of inhibitory plasticity. Feedback inhibition (C4) adapts until pyramidal firing approaches ρ, so ρ sets the regional excitation/inhibition balance. Lower ρ = hypoexcitability, higher ρ = hyperexcitability.",
  },
  eiShift: {
    group: "ei", label: "Regional E/I shift Δρ", min: -2, max: 1, step: 0.05, default: 0, unit: "Hz",
    help: "Added to ρ in proportion to regional vulnerability. Negative values model hypoexcitability concentrated in vulnerable regions.",
  },
  plasticity: {
    group: "ei", label: "Inhibitory plasticity", type: "boolean", default: true,
    help: "Homeostatic inhibitory synaptic plasticity on C4. When off, C4 stays fixed and ρ has no effect.",
  },
  tau: {
    group: "ei", label: "Plasticity time constant τ", min: 0.5, max: 10, step: 0.1, default: 2, unit: "s",
    help: "How fast C4 tracks the target. Burn-in uses an accelerated τ so recordings start near equilibrium.",
  },
  // --- Network and local dynamics -----------------------------------------
  coupling: {
    group: "network", label: "Global coupling K", min: 0, max: 2.5, step: 0.01, default: 0.6, unit: "",
    help: "Strength of long-range pyramidal input through the structural connectome (normalised by the intact network's mean strength).",
  },
  drive: {
    group: "network", label: "Basal input p", min: 150, max: 320, step: 1, default: 220, unit: "Hz",
    help: "Mean extrinsic input to pyramidal cells (pulses/s).",
  },
  alphaMix: {
    group: "network", label: "Slow-column weight", min: 0, max: 1, step: 0.01, default: 0.9, unit: "",
    help: "Mixing between the slow (alpha-generating, ~10 Hz) and fast (gamma-generating, ~40 Hz) Jansen-Rit columns in each region.",
  },
  noise: {
    group: "network", label: "Input noise σ", min: 0, max: 30, step: 0.1, default: 10, unit: "",
    help: "Intensity of stochastic input. Noise drives fluctuations around the deterministic dynamics.",
  },
  // --- Simulation and analysis --------------------------------------------
  duration: {
    group: "run", label: "Recorded duration", min: 10, max: 180, step: 5, default: 60, unit: "s",
    help: "Seconds analysed after burn-in. Metaconnectivity needs many windows, so longer runs give more reliable viscosity.",
  },
  seed: {
    group: "run", label: "Random seed", min: 0, max: 999, step: 1, default: 7, unit: "",
    help: "Noise realisation. Re-run with different seeds to check that an effect is robust.",
  },
  fcMeasure: {
    group: "run", label: "FC measure", type: "select", default: "aec",
    options: { aec: "Amplitude envelope correlation", corr: "Band-signal correlation", plv: "Phase-locking value" },
    help: "Pairwise coupling metric used for static FC and for the sliding-window FC that feeds metaconnectivity.",
  },
  mcWindow: {
    group: "run", label: "Window length", min: 1, max: 6, step: 0.5, default: 2, unit: "s",
    help: "Sliding-window length for dynamic FC.",
  },
  mcStep: {
    group: "run", label: "Window step", min: 0.25, max: 3, step: 0.25, default: 0.5, unit: "s",
    help: "Step between consecutive windows.",
  },
};

export const GROUPS = [
  { id: "disintegration", title: "Structural disintegration" },
  { id: "ei", title: "E/I balance & homeostasis" },
  { id: "network", title: "Network & local dynamics" },
  { id: "run", title: "Simulation & analysis" },
];

export const SWEEPABLE = ["integrity", "severity", "rho", "eiShift", "coupling", "drive", "alphaMix", "noise", "tau"];

export function defaultParams() {
  return Object.fromEntries(Object.entries(PARAMS).map(([k, d]) => [k, d.default]));
}

/** Coerce and clamp an arbitrary object into a valid parameter set. */
export function sanitizeParams(input = {}) {
  const out = defaultParams();
  for (const [key, def] of Object.entries(PARAMS)) {
    if (!(key in input)) continue;
    const v = input[key];
    if (def.type === "boolean") out[key] = v === true || v === "true" || v === 1 || v === "1";
    else if (def.type === "select") out[key] = Object.hasOwn(def.options, v) ? v : def.default;
    else {
      const num = Number(v);
      if (Number.isFinite(num)) out[key] = Math.min(def.max, Math.max(def.min, num));
    }
  }
  return out;
}

export function formatParam(key, value) {
  const def = PARAMS[key];
  if (!def) return String(value);
  if (def.type === "boolean") return value ? "On" : "Off";
  if (def.type === "select") return def.options[value] ?? value;
  const decimals = def.step >= 1 ? 0 : def.step >= 0.1 ? 1 : 2;
  const unit = def.unit ? (def.unit === "×" ? "×" : ` ${def.unit}`) : "";
  const sign = key === "eiShift" && value > 0 ? "+" : "";
  return `${sign}${Number(value).toFixed(decimals)}${unit}`;
}
