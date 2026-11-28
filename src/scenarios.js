// Scenario library. Parameter values were chosen with scripts/calibrate.mjs
// (multi-seed sweeps) so that each scenario lands in a reproducible regime.
// They are mechanistic illustrations, NOT fits to patient data.

export const REFERENCES = {
  coronel2024: {
    short: "Coronel-Oliveros et al., 2024",
    full: "Coronel-Oliveros C, et al. Viscous dynamics associated with hypoexcitation and structural disintegration in neurodegeneration via generative whole-brain modeling. Alzheimer's & Dementia. 2024;20(5):3228–3250.",
    url: "https://doi.org/10.1002/alz.13788",
  },
  coronel2025: {
    short: "Coronel-Oliveros, Moguilner et al., 2025",
    full: "Coronel-Oliveros C, Moguilner S, et al. Diversity-sensitive brain clocks linked to biophysical mechanisms in aging and dementia. Nature Mental Health. 2025.",
    url: "https://doi.org/10.1038/s44220-025-00502-7",
  },
  jeong2004: {
    short: "Jeong, 2004",
    full: "Jeong J. EEG dynamics in patients with Alzheimer's disease. Clinical Neurophysiology. 2004;115(7):1490–1505.",
    url: "https://doi.org/10.1016/j.clinph.2004.01.001",
  },
  babiloni2020: {
    short: "Babiloni et al., 2020",
    full: "Babiloni C, et al. What electrophysiology tells us about Alzheimer's disease: a window into the synchronization and connectivity of brain neurons. Neurobiology of Aging. 2020;85:58–73.",
    url: "https://doi.org/10.1016/j.neurobiolaging.2019.09.008",
  },
  klimesch1999: {
    short: "Klimesch, 1999",
    full: "Klimesch W. EEG alpha and theta oscillations reflect cognitive and memory performance: a review and analysis. Brain Research Reviews. 1999;29(2–3):169–195.",
    url: "https://doi.org/10.1016/S0165-0173(98)00056-3",
  },
  lindau2003: {
    short: "Lindau et al., 2003",
    full: "Lindau M, et al. Quantitative EEG abnormalities and cognitive dysfunctions in frontotemporal dementia and Alzheimer's disease. Dementia and Geriatric Cognitive Disorders. 2003;15(2):106–114.",
    url: "https://doi.org/10.1159/000067973",
  },
};

const HEALTHY = { integrity: 1, pattern: "none", severity: 0, rho: 4, eiShift: 0, plasticity: true, tau: 2, coupling: 0.6, drive: 220, alphaMix: 0.9, noise: 10 };

export const SCENARIOS = {
  healthy: {
    label: "Healthy adult",
    group: "Reference",
    summary: "Intact connectome, balanced excitability, homeostatic inhibition on. Posterior-dominant alpha near 10–11 Hz with modest long-range alpha coupling.",
    params: { ...HEALTHY },
  },
  aging: {
    label: "Healthy aging",
    group: "Clinical-style",
    summary: "Mechanism proposed for aging-related brain-age gaps: mild global disintegration with hyperexcitability (higher ρ).",
    mechanism: "Hyperexcitability + mild global disintegration",
    params: { ...HEALTHY, rho: 4.3, integrity: 0.85 },
    expectations: [
      { metric: "peakFrequency", direction: "down", note: "Alpha peak frequency declines with age.", ref: "klimesch1999" },
      { metric: "rel_alpha", direction: "down", note: "Alpha power tends to decrease with age.", ref: "babiloni2020" },
    ],
    references: ["coronel2025"],
  },
  ad: {
    label: "Alzheimer-like",
    group: "Clinical-style",
    summary: "Temporo-parietal disintegration and hypoexcitability concentrated in vulnerable regions, on top of a mild global loss of excitability and white matter.",
    mechanism: "Hypoexcitability + severe, posterior-weighted disintegration",
    params: { ...HEALTHY, pattern: "ad", severity: 0.6, integrity: 0.8, rho: 3.6, eiShift: -0.8 },
    expectations: [
      { metric: "peakFrequency", direction: "down", note: "Slowing of the dominant rhythm.", ref: "jeong2004" },
      { metric: "slowingRatio", direction: "up", note: "Power shifts from alpha/beta to delta/theta.", ref: "jeong2004" },
      { metric: "rel_theta", direction: "up", note: "Increased theta power.", ref: "babiloni2020" },
      { metric: "rel_alpha", direction: "down", note: "Reduced posterior alpha power.", ref: "babiloni2020" },
      { metric: "fc_alpha", direction: "down", note: "Reduced alpha-band functional coupling.", ref: "babiloni2020" },
      { metric: "visc_beta", direction: "up", note: "More viscous beta-band metaconnectivity.", ref: "coronel2024" },
      { metric: "visc_alpha", direction: "up", note: "Not reported for alpha in the source study; shown to contrast with beta.", ref: "coronel2024", exploratory: true },
    ],
    references: ["coronel2024", "coronel2025"],
  },
  bvftd: {
    label: "bvFTD-like",
    group: "Clinical-style",
    summary: "Fronto-insular and anterior-temporal disintegration with regional hypoexcitability. Posterior generators are relatively spared.",
    mechanism: "Regional (frontal) hypoexcitability + disintegration",
    params: { ...HEALTHY, pattern: "bvftd", severity: 0.7, integrity: 0.85, rho: 3.9, eiShift: -0.8 },
    expectations: [
      { metric: "slowingRatio", direction: "up", note: "Some slowing, but milder than in AD at comparable stages.", ref: "lindau2003" },
      { metric: "visc_beta", direction: "up", note: "More viscous beta-band metaconnectivity.", ref: "coronel2024" },
    ],
    references: ["coronel2024", "lindau2003"],
  },
  disintegration: {
    label: "Disintegration only",
    group: "Single mechanism",
    summary: "Uniform loss of 40% of structural weight with excitability left intact. Isolates the contribution of connectome damage.",
    mechanism: "Global structural disintegration",
    params: { ...HEALTHY, integrity: 0.6 },
  },
  hypoexcitability: {
    label: "Hypoexcitability only",
    group: "Single mechanism",
    summary: "Lower firing set point everywhere (ρ = 3.4 Hz); homeostatic inhibition rises to enforce it. Isolates the contribution of E/I shift.",
    mechanism: "Global hypoexcitability",
    params: { ...HEALTHY, rho: 3.4 },
  },
  noHomeostasis: {
    label: "Homeostasis off",
    group: "Single mechanism",
    summary: "Inhibitory plasticity disabled: C4 stays at its initial value and firing is no longer regulated.",
    mechanism: "Loss of inhibitory synaptic plasticity",
    params: { ...HEALTHY, plasticity: false },
  },
};

export const SCENARIO_ORDER = ["healthy", "aging", "ad", "bvftd", "disintegration", "hypoexcitability", "noHomeostasis"];

/**
 * Compare an observed change with a literature expectation.
 * Returns "match", "mismatch" or "weak".
 */
export function evaluateExpectation(expectation, reference, condition) {
  if (!Number.isFinite(reference) || !Number.isFinite(condition)) return "weak";
  const delta = condition - reference;
  const rel = delta / Math.max(1e-9, Math.abs(reference));
  if (expectation.direction === "up") return rel > 0.05 ? "match" : rel < -0.05 ? "mismatch" : "weak";
  if (expectation.direction === "down") return rel < -0.05 ? "match" : rel > 0.05 ? "mismatch" : "weak";
  return "weak";
}
