// Anatomically informed, synthetic structural connectome.
//
// The research model this lab is based on uses subject or group diffusion-MRI
// connectomes in the AAL90 parcellation. Those matrices are not redistributed
// here, so the lab ships a deterministic 24-region connectome built from
// published organising principles instead:
//   * exponential distance rule (connection strength decays with distance),
//   * strong homotopic callosal links (weak for medial temporal structures),
//   * boosted major association tracts (SLF, arcuate, uncinate, cingulum,
//     IFOF, ILF).
// It is a teaching scaffold, not an empirical matrix. Users can replace it
// with their own matrix via CSV import.

/** Region definitions for the left hemisphere; the right is mirrored. */
const LEFT_REGIONS = [
  { key: "dlPFC", name: "Dorsolateral prefrontal", lobe: "frontal", mni: [-38, 32, 38] },
  { key: "OFC", name: "Orbitofrontal", lobe: "frontal", mni: [-24, 40, -16] },
  { key: "ACC", name: "Anterior cingulate", lobe: "cingulate", mni: [-6, 32, 20] },
  { key: "M1", name: "Precentral (motor)", lobe: "frontal", mni: [-40, -12, 52] },
  { key: "INS", name: "Insula", lobe: "insula", mni: [-38, 4, 2] },
  { key: "TP", name: "Temporal pole", lobe: "temporal", mni: [-40, 14, -30] },
  { key: "LTC", name: "Lateral temporal", lobe: "temporal", mni: [-56, -30, -4] },
  { key: "HIP", name: "Hippocampus / MTL", lobe: "temporal", mni: [-26, -22, -14] },
  { key: "PCC", name: "Posterior cingulate / precuneus", lobe: "parietal", mni: [-6, -56, 34] },
  { key: "IPL", name: "Inferior parietal (angular)", lobe: "parietal", mni: [-46, -60, 36] },
  { key: "SPL", name: "Superior parietal / sensory", lobe: "parietal", mni: [-26, -52, 60] },
  { key: "OCC", name: "Occipital", lobe: "occipital", mni: [-20, -90, 4] },
];

// Major association tracts (within hemisphere), as pairs of region keys and
// a relative boost applied on top of the distance rule.
const TRACTS = [
  ["dlPFC", "IPL", 0.55], // superior longitudinal fasciculus
  ["dlPFC", "LTC", 0.4], // arcuate fasciculus
  ["OFC", "TP", 0.55], // uncinate fasciculus
  ["ACC", "PCC", 0.6], // cingulum (dorsal)
  ["PCC", "HIP", 0.5], // cingulum (parahippocampal)
  ["HIP", "TP", 0.35],
  ["OFC", "OCC", 0.25], // inferior fronto-occipital fasciculus
  ["LTC", "OCC", 0.35], // inferior longitudinal fasciculus
  ["PCC", "IPL", 0.4], // posterior default-mode core
  ["dlPFC", "ACC", 0.35],
  ["M1", "SPL", 0.35],
  ["INS", "ACC", 0.35],
];

// Homotopic callosal strength by region (medial temporal structures connect
// mostly via the small anterior/hippocampal commissures).
const HOMOTOPIC = {
  dlPFC: 0.55, OFC: 0.4, ACC: 0.7, M1: 0.5, INS: 0.2, TP: 0.15,
  LTC: 0.2, HIP: 0.12, PCC: 0.75, IPL: 0.35, SPL: 0.5, OCC: 0.55,
};

export const REGIONS = [
  ...LEFT_REGIONS.map((r) => ({ ...r, hemi: "L", label: `L ${r.key}` })),
  ...LEFT_REGIONS.map((r) => ({ ...r, hemi: "R", label: `R ${r.key}`, mni: [-r.mni[0], r.mni[1], r.mni[2]] })),
];

/**
 * Regional vulnerability (0..1) used to target structural disintegration and
 * local E/I shifts. The patterns follow the canonical topography of atrophy:
 * temporo-parietal / posterior-medial for typical Alzheimer's disease and
 * fronto-insular / anterior-temporal for behavioural-variant FTD. Values are
 * qualitative weights, not voxel statistics.
 */
export const ATROPHY_PATTERNS = {
  none: { label: "None", description: "No regional targeting.", weights: {} },
  uniform: { label: "Uniform", description: "All regions equally affected.", weights: Object.fromEntries(LEFT_REGIONS.map((r) => [r.key, 1])) },
  ad: {
    label: "Alzheimer-like (temporo-parietal)",
    description: "Medial temporal lobe, posterior cingulate/precuneus, inferior parietal and lateral temporal cortex.",
    weights: { HIP: 1, PCC: 0.85, IPL: 0.75, LTC: 0.7, TP: 0.5, dlPFC: 0.3, SPL: 0.3, INS: 0.2, OFC: 0.15, ACC: 0.15, OCC: 0.08, M1: 0.05 },
  },
  bvftd: {
    label: "bvFTD-like (fronto-insular)",
    description: "Orbitofrontal, anterior cingulate, insula, temporal pole and dorsolateral prefrontal cortex.",
    weights: { OFC: 1, ACC: 0.9, INS: 0.9, TP: 0.8, dlPFC: 0.6, HIP: 0.35, LTC: 0.3, M1: 0.1, PCC: 0.1, IPL: 0.1, SPL: 0.05, OCC: 0 },
  },
};

/** Return an atrophy weight vector (length = n regions) for a pattern key. */
export function atrophyVector(patternKey, regions = REGIONS, custom = null) {
  if (patternKey === "custom" && custom) return Float64Array.from(regions, (_, i) => custom[i] ?? 0);
  const pattern = ATROPHY_PATTERNS[patternKey] || ATROPHY_PATTERNS.none;
  return Float64Array.from(regions, (r) => pattern.weights[r.key] ?? 0);
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Build the default 24-region structural connectivity matrix (symmetric,
 * zero diagonal, max weight = 1).
 */
export function buildDefaultConnectome({ lambda = 1 / 22, threshold = 0.04 } = {}) {
  const n = REGIONS.length;
  const W = Array.from({ length: n }, () => new Float64Array(n));
  const index = new Map(REGIONS.map((r, i) => [r.label, i]));
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const a = REGIONS[i];
      const b = REGIONS[j];
      let w = 0;
      if (a.hemi === b.hemi) {
        w = Math.exp(-lambda * distance(a.mni, b.mni));
      } else if (a.key === b.key) {
        w = HOMOTOPIC[a.key];
      } else if ((a.lobe === "cingulate" || a.key === "PCC") && (b.lobe === "cingulate" || b.key === "PCC")) {
        w = 0.06; // sparse heterotopic midline links
      }
      W[i][j] = w;
      W[j][i] = w;
    }
  }
  for (const hemi of ["L", "R"]) {
    for (const [ka, kb, boost] of TRACTS) {
      const i = index.get(`${hemi} ${ka}`);
      const j = index.get(`${hemi} ${kb}`);
      W[i][j] += boost;
      W[j][i] += boost;
    }
  }
  return normaliseMatrix(W, threshold);
}

/** Scale to max 1, zero the diagonal, symmetrise and drop weak edges. */
export function normaliseMatrix(W, threshold = 0) {
  const n = W.length;
  const out = Array.from({ length: n }, () => new Float64Array(n));
  let max = 0;
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      if (i === j) continue;
      const v = Math.max(0, 0.5 * (Number(W[i][j]) + Number(W[j][i])));
      out[i][j] = Number.isFinite(v) ? v : 0;
      if (out[i][j] > max) max = out[i][j];
    }
  }
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      out[i][j] = max > 0 ? out[i][j] / max : 0;
      if (out[i][j] < threshold) out[i][j] = 0;
    }
  }
  return out;
}

/**
 * Apply structural disintegration.
 *   integrity  global multiplicative scaling of every edge (1 = intact)
 *   severity   regional damage (0..1): edge i-j is scaled by
 *              (1 - severity*v_i) * (1 - severity*v_j), v = vulnerability
 */
export function perturbConnectome(W, { integrity = 1, severity = 0, vulnerability = null } = {}) {
  const n = W.length;
  const out = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i += 1) {
    const vi = vulnerability ? vulnerability[i] : 0;
    for (let j = 0; j < n; j += 1) {
      const vj = vulnerability ? vulnerability[j] : 0;
      out[i][j] = W[i][j] * integrity * (1 - severity * vi) * (1 - severity * vj);
    }
  }
  return out;
}

/** Mean in-strength of a matrix (used to normalise the coupling term). */
export function meanStrength(W) {
  let sum = 0;
  for (const row of W) for (const v of row) sum += v;
  return sum / Math.max(1, W.length);
}

/** Basic graph descriptors for display. */
export function graphSummary(W) {
  const n = W.length;
  let edges = 0;
  let total = 0;
  const strength = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      strength[i] += W[i][j];
      if (j > i && W[i][j] > 0) {
        edges += 1;
        total += W[i][j];
      }
    }
  }
  return {
    density: edges / Math.max(1, (n * (n - 1)) / 2),
    totalWeight: total,
    meanStrength: strength.reduce((a, b) => a + b, 0) / Math.max(1, n),
    strength,
  };
}

/**
 * Lay out arbitrary regions for drawing. Uses MNI x/y (axial view) when
 * available; otherwise places nodes on a circle split by hemisphere order.
 */
export function layoutRegions(regions) {
  if (regions.every((r) => Array.isArray(r.mni))) {
    return regions.map((r) => ({ x: (r.mni[0] + 75) / 150, y: 1 - (r.mni[1] + 105) / 165 }));
  }
  const n = regions.length;
  return regions.map((_, i) => {
    const angle = -Math.PI / 2 + (i / n) * Math.PI * 2;
    return { x: 0.5 + 0.42 * Math.cos(angle), y: 0.5 + 0.42 * Math.sin(angle) };
  });
}
