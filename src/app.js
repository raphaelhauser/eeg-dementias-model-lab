// EEG Dementias Model Lab — UI controller.
import { PARAMS, GROUPS, SWEEPABLE, defaultParams, sanitizeParams, formatParam } from "./model/params.js";
import { REGIONS, layoutRegions, ATROPHY_PATTERNS } from "./model/connectome.js";
import { BANDS, relativePsd } from "./analysis/spectral.js";
import { METRICS, formatMetric } from "./pipeline.js";
import { SCENARIOS, SCENARIO_ORDER, REFERENCES, evaluateExpectation } from "./scenarios.js";
import { encodeState, decodeState, parsePsdCsv, parseTimeSeriesCsv, parseMatrixCsv, toCsv } from "./io.js";
import { crossEntropyFit, spectralLoss, FITTABLE } from "./fit.js";
import { WorkerPool } from "./ui/workerPool.js";
import * as charts from "./ui/charts.js";

const $ = (id) => document.getElementById(id);
const RUN_KEYS = ["duration", "seed", "fcMeasure", "mcWindow", "mcStep"];
const ALPHA = BANDS.find((b) => b.id === "alpha");
const pool = new WorkerPool();

const state = {
  params: defaultParams(),
  scenario: "healthy",
  tab: "simulate",
  network: null, // { name, regions, sc } for a user-supplied connectome
  customVulnerability: new Array(REGIONS.length).fill(0),
  result: null,
  reference: null,
  referenceKey: "",
  imported: null,
  compare: null,
  sweep: null,
  fit: null,
  brainMetric: "peak",
  matrixKind: "fc",
  matrixBand: "alpha",
  selectedRegion: null,
  runToken: 0,
};

// ------------------------------------------------------------------ utils
function toast(message, ms = 2600) {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    el.hidden = true;
  }, ms);
}

function setStatus(text, busy = false) {
  const el = $("status");
  el.textContent = text;
  el.classList.toggle("busy", busy);
}

function download(name, content, type = "text/csv") {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const mean = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const sd = (a) => {
  const m = mean(a);
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / Math.max(1, a.length - 1));
};
const regions = () => state.network?.regions ?? REGIONS;
const positions = () => layoutRegions(regions());
const series = () => ({ s1: charts.token("--series-1"), s2: charts.token("--series-2"), s3: charts.token("--series-3") });
const runSettings = (p = state.params) => Object.fromEntries(RUN_KEYS.map((k) => [k, p[k]]));

function networkPayload() {
  const cv = state.customVulnerability;
  if (state.network) return { regions: state.network.regions, sc: state.network.sc, customVulnerability: cv };
  return cv.some((v) => v > 0) ? { customVulnerability: cv } : null;
}

function legend(el, items) {
  el.innerHTML = items
    .filter(Boolean)
    .map((it) => `<span><i class="${it.dash ? "dash" : ""} ${it.box ? "box" : ""}" style="${it.box ? `background:${it.color}` : `border-color:${it.color}`}"></i>${esc(it.name)}</span>`)
    .join("");
}

// ------------------------------------------------------------- sidebar
function buildSidebar() {
  const list = $("scenarioList");
  let lastGroup = "";
  for (const key of SCENARIO_ORDER) {
    const sc = SCENARIOS[key];
    if (sc.group !== lastGroup) {
      const g = document.createElement("span");
      g.className = "group-label";
      g.textContent = sc.group;
      list.appendChild(g);
      lastGroup = sc.group;
    }
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.setAttribute("role", "radio");
    b.dataset.scenario = key;
    b.textContent = sc.label;
    b.addEventListener("click", () => applyScenario(key));
    list.appendChild(b);
  }

  const container = $("paramGroups");
  for (const group of GROUPS) {
    const det = document.createElement("details");
    det.className = "param-group";
    det.open = group.id !== "run" && !matchMedia("(max-width: 980px)").matches;
    det.innerHTML = `<summary>${group.title}</summary>`;
    for (const [key, def] of Object.entries(PARAMS)) {
      if (def.group !== group.id) continue;
      const wrap = document.createElement("div");
      wrap.className = "param";
      wrap.dataset.key = key;
      const id = `p-${key}`;
      const info = `<button type="button" class="info" data-help="${esc(def.help)}" aria-label="About ${esc(def.label)}">?</button>`;
      if (def.type === "boolean") {
        wrap.innerHTML = `<div class="param-head"><label class="toggle"><input type="checkbox" id="${id}" /> ${def.label}</label>${info}</div>`;
      } else if (def.type === "select") {
        wrap.innerHTML = `<div class="param-head"><label for="${id}">${def.label} ${info}</label></div><select id="${id}">${Object.entries(def.options).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>`;
      } else {
        wrap.innerHTML = `<div class="param-head"><label for="${id}">${def.label} ${info}</label><output id="${id}-out"></output></div><input type="range" id="${id}" min="${def.min}" max="${def.max}" step="${def.step}" />`;
      }
      det.appendChild(wrap);
      const input = wrap.querySelector(`#${id}`);
      const handler = () => {
        state.params[key] = def.type === "boolean" ? input.checked : def.type === "select" ? input.value : Number(input.value);
        syncSidebar();
        onParamsChanged();
      };
      input.addEventListener(def.type === "boolean" || def.type === "select" ? "change" : "input", handler);
    }
    container.appendChild(det);
  }
  container.addEventListener("pointerover", (e) => {
    const b = e.target.closest(".info");
    if (b) {
      const r = b.getBoundingClientRect();
      charts.showTooltip(esc(b.dataset.help), r.right, r.top);
    }
  });
  container.addEventListener("pointerout", (e) => {
    if (e.target.closest(".info")) charts.hideTooltip();
  });
  container.addEventListener("focusin", (e) => {
    const b = e.target.closest(".info");
    if (b) {
      const r = b.getBoundingClientRect();
      charts.showTooltip(esc(b.dataset.help), r.right, r.top);
    }
  });
  container.addEventListener("focusout", () => charts.hideTooltip());
}

function syncSidebar() {
  const base = state.scenario ? SCENARIOS[state.scenario].params : null;
  for (const [key, def] of Object.entries(PARAMS)) {
    const input = $(`p-${key}`);
    const v = state.params[key];
    if (def.type === "boolean") input.checked = v;
    else input.value = v;
    const out = $(`p-${key}-out`);
    if (out) out.value = formatParam(key, v);
    const changed = base && key in base && base[key] !== v;
    input.closest(".param").classList.toggle("changed", Boolean(changed));
  }
  document.querySelectorAll("[data-scenario]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.scenario === state.scenario)));
  const sc = state.scenario ? SCENARIOS[state.scenario] : null;
  $("scenarioSummary").textContent = sc ? sc.summary + (isModified() ? " (modified)" : "") : "Custom parameter set.";
  // Patterns tied to the default atlas cannot apply to custom networks.
  const patternSel = $("p-pattern");
  for (const opt of patternSel.options) opt.disabled = Boolean(state.network) && (opt.value === "ad" || opt.value === "bvftd");
  $("p-tau").disabled = !state.params.plasticity;
}

function isModified() {
  if (!state.scenario) return true;
  const base = SCENARIOS[state.scenario].params;
  return Object.keys(base).some((k) => base[k] !== state.params[k]);
}

function applyScenario(key, run = true) {
  state.scenario = key;
  state.params = sanitizeParams({ ...defaultParams(), ...SCENARIOS[key].params, ...runSettings() });
  syncSidebar();
  if (run) runMain();
}

let debounceTimer = 0;
function onParamsChanged() {
  if (!$("autoRun").checked) {
    setStatus("Settings changed — press Run");
    return;
  }
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(runMain, 350);
}

// ---------------------------------------------------------- simulation
async function runMain() {
  const token = ++state.runToken;
  pool.cancel("main");
  setStatus("Simulating…", true);
  const t0 = performance.now();
  ensureReference();
  try {
    const res = await pool.run("run", { params: state.params, network: networkPayload() }, { group: "main" });
    if (token !== state.runToken) return;
    state.result = res;
    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    setStatus(`Done in ${dt} s`);
    updateHash();
    renderSimulate();
  } catch (error) {
    if (error.cancelled) return;
    console.error(error);
    setStatus("Simulation failed");
    toast(`Simulation failed: ${error.message}`);
  }
}

function referenceParams() {
  return sanitizeParams({ ...defaultParams(), ...SCENARIOS.healthy.params, ...runSettings() });
}

async function ensureReference() {
  const key = JSON.stringify({ ...runSettings(), net: state.network?.name ?? "default" });
  if (key === state.referenceKey && state.reference) return state.reference;
  state.referenceKey = key;
  state.reference = null;
  pool.cancel("ref");
  try {
    const net = state.network ? { regions: state.network.regions, sc: state.network.sc } : null;
    const res = await pool.run("run", { params: referenceParams(), network: net }, { group: "ref" });
    if (key !== state.referenceKey) return null;
    state.reference = res;
    if (state.result) renderSimulate();
    return res;
  } catch (error) {
    if (!error.cancelled) console.error(error);
    return null;
  }
}

// ------------------------------------------------------------ simulate view
const BRAIN_METRICS = {
  peak: { label: "Peak frequency (Hz)", get: (r) => r.analysis.regional.map((x) => x.peakFrequency), range: [4, 14], fmt: (v) => `${v.toFixed(1)} Hz` },
  thetaAlpha: { label: "θ/α ratio", get: (r) => r.analysis.regional.map((x) => x.thetaAlpha), fmt: (v) => v.toFixed(2) },
  relAlpha: { label: "Relative α power", get: (r) => r.analysis.regional.map((x) => x.relative.alpha), range: [0, 1], fmt: (v) => `${(v * 100).toFixed(0)}%` },
  relTheta: { label: "Relative θ power", get: (r) => r.analysis.regional.map((x) => x.relative.theta), range: [0, 1], fmt: (v) => `${(v * 100).toFixed(0)}%` },
  fcStrength: { label: "FC strength (selected band)", get: (r) => Array.from(r.analysis.fc[state.matrixBand].strength), fmt: (v) => v.toFixed(3) },
  firing: { label: "Mean firing (Hz)", get: (r) => Array.from(r.firing.perRegion), fmt: (v) => `${v.toFixed(2)} Hz` },
  c4: { label: "Feedback inhibition C4", get: (r) => Array.from(r.firing.c4PerRegion), fmt: (v) => v.toFixed(1) },
  rho: { label: "Target firing ρ", get: (r) => Array.from(r.net.rho), fmt: (v) => `${v.toFixed(2)} Hz` },
  scLoss: {
    label: "Structural strength lost",
    get: (r) => r.net.W.map((row, i) => {
      const a = row.reduce((x, y) => x + y, 0);
      const b = r.net.intact[i].reduce((x, y) => x + y, 0);
      return b > 0 ? 1 - a / b : 0;
    }),
    range: [0, 1],
    fmt: (v) => `${(v * 100).toFixed(0)}%`,
  },
  vulnerability: { label: "Pattern vulnerability", get: (r) => Array.from(r.net.vulnerability), range: [0, 1], fmt: (v) => v.toFixed(2) },
};

function buildSimulateControls() {
  $("brainMetric").innerHTML = Object.entries(BRAIN_METRICS).map(([k, m]) => `<option value="${k}">${m.label}</option>`).join("");
  $("matrixBand").innerHTML = BANDS.map((b) => `<option value="${b.id}">${b.symbol} ${b.name} (${b.min}–${b.max} Hz)</option>`).join("");
  $("matrixBand").value = state.matrixBand;
  $("brainMetric").addEventListener("change", (e) => {
    state.brainMetric = e.target.value;
    renderBrain();
  });
  $("matrixKind").addEventListener("change", (e) => {
    state.matrixKind = e.target.value;
    renderMatrix();
  });
  $("matrixBand").addEventListener("change", (e) => {
    state.matrixBand = e.target.value;
    renderMatrix();
    if (state.brainMetric === "fcStrength") renderBrain();
  });
  $("traceStart").addEventListener("input", renderTraces);
  $("traceWindow").addEventListener("change", renderTraces);
}

function kpiTile(label, value, unit, delta, help) {
  return `<div class="kpi"><div class="label">${esc(label)} <button type="button" class="info" data-help="${esc(help)}" aria-label="About ${esc(label)}">?</button></div><div class="value">${value}${unit ? `<small>${unit}</small>` : ""}</div><div class="delta">${delta}</div></div>`;
}

function deltaText(key, value, refValue) {
  if (!state.reference || !Number.isFinite(refValue) || !Number.isFinite(value)) return state.reference ? "" : "computing healthy reference…";
  const m = METRICS[key];
  const d = (value - refValue) * (m.scale ?? 1);
  if (Math.abs(d) < 10 ** -m.digits) return `same as healthy (${formatMetric(key, refValue)})`;
  return `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(m.digits)}${m.unit === "%" ? " pts" : m.unit ? ` ${m.unit}` : ""} vs healthy ${formatMetric(key, refValue)}`;
}

function renderKpis() {
  const r = state.result;
  const s = r.summary;
  const ref = state.reference?.summary ?? {};
  const v = (k, d = METRICS[k].digits) => (Number.isFinite(s[k]) ? (s[k] * (METRICS[k].scale ?? 1)).toFixed(d) : "—");
  $("kpis").innerHTML = [
    kpiTile("Peak frequency", v("peakFrequency", 1), "Hz", deltaText("peakFrequency", s.peakFrequency, ref.peakFrequency), METRICS.peakFrequency.help),
    kpiTile("Slowing ratio", v("slowingRatio"), "", deltaText("slowingRatio", s.slowingRatio, ref.slowingRatio), METRICS.slowingRatio.help),
    kpiTile("Relative α", v("rel_alpha", 0), "%", deltaText("rel_alpha", s.rel_alpha, ref.rel_alpha), METRICS.rel_alpha.help),
    kpiTile("Mean FC α", v("fc_alpha"), "", deltaText("fc_alpha", s.fc_alpha, ref.fc_alpha), METRICS.fc_alpha.help),
    kpiTile("Viscosity β", v("visc_beta"), "", `ratio to chance ${v("vratio_beta", 2)}${ref.visc_beta ? ` · healthy ${formatMetric("visc_beta", ref.visc_beta)}` : ""}`, METRICS.visc_beta.help),
    kpiTile("Mean firing", v("firing"), "Hz", `target ρ ${r.firing.target.toFixed(2)} Hz · C4 ${r.firing.c4.toFixed(1)}`, "Mean pyramidal firing after burn-in, the plasticity target and the resulting feedback inhibition."),
  ].join("");
  $("kpis").querySelectorAll(".info").forEach((b) => {
    b.addEventListener("pointerenter", () => {
      const rc = b.getBoundingClientRect();
      charts.showTooltip(esc(b.dataset.help), rc.right, rc.bottom);
    });
    b.addEventListener("pointerleave", charts.hideTooltip);
  });
}

function interpretation() {
  const r = state.result;
  const s = r.summary;
  const ref = state.reference?.summary;
  const p = r.params;
  const notes = [];
  if (ref) {
    const dPaf = s.peakFrequency - ref.peakFrequency;
    if (dPaf < -0.8) notes.push(`Dominant rhythm slowed from ${ref.peakFrequency.toFixed(1)} to ${s.peakFrequency.toFixed(1)} Hz — the EEG slowing typical of Alzheimer's disease.`);
    else if (dPaf > 0.8) notes.push(`Dominant rhythm is faster than the healthy reference (${ref.peakFrequency.toFixed(1)} → ${s.peakFrequency.toFixed(1)} Hz).`);
    const ratio = s.slowingRatio / Math.max(1e-9, ref.slowingRatio);
    if (ratio > 1.5) notes.push(`Slow-wave share rose ×${ratio.toFixed(1)}: (δ+θ)/(α+β) went from ${ref.slowingRatio.toFixed(2)} to ${s.slowingRatio.toFixed(2)}.`);
    const dFc = (s.fc_alpha - ref.fc_alpha) / Math.max(1e-6, Math.abs(ref.fc_alpha));
    if (dFc < -0.3) notes.push(`Long-range alpha coupling fell by ${Math.round(-dFc * 100)}% (mean FC α ${ref.fc_alpha.toFixed(3)} → ${s.fc_alpha.toFixed(3)}).`);
    else if (dFc > 0.3) notes.push(`Alpha coupling rose by ${Math.round(dFc * 100)}% (mean FC α ${ref.fc_alpha.toFixed(3)} → ${s.fc_alpha.toFixed(3)}); check theta FC too — slowed networks often hypersynchronise.`);
    if (Math.abs(dPaf) <= 0.8 && ratio <= 1.5 && Math.abs(dFc) <= 0.3) notes.push("Spectrum and alpha coupling are close to the healthy reference.");
  }
  const warns = [];
  if (r.sim.diverged) warns.push("The simulation diverged (non-finite values). Reduce coupling or drive.");
  if (!p.plasticity) warns.push("Inhibitory plasticity is off, so ρ, Δρ and τ have no effect.");
  else if (Math.abs(s.firingError) > 0.3) warns.push(`Firing sits ${Math.abs(s.firingError).toFixed(2)} Hz ${s.firingError < 0 ? "below" : "above"} its target: the regime oscillates strongly, so plasticity cannot fully enforce ρ.`);
  const mc = r.analysis.fc.beta?.mc;
  if (mc && mc.windows < 60) warns.push(`Metaconnectivity uses only ${mc.windows} windows; lengthen the recording for stable viscosity estimates.`);
  if (state.network && (p.pattern === "ad" || p.pattern === "bvftd")) warns.push("Atlas-specific patterns are ignored for a custom connectome; use Uniform or Custom.");
  if (p.pattern === "custom" && !state.customVulnerability.some((v) => v > 0)) warns.push("Custom pattern selected: click regions on the brain map to mark them vulnerable.");
  $("interpretation").innerHTML = notes.map((n) => `<div class="note">${esc(n)}</div>`).join("") + warns.map((n) => `<div class="note warn">${esc(n)}</div>`).join("");
}

function renderSimulate() {
  if (!state.result || state.tab !== "simulate") return;
  renderKpis();
  interpretation();
  renderPsd();
  renderBands();
  renderBrain();
  renderMatrix();
  renderTraces();
  renderHomeostasis();
}

function psdSeries() {
  const c = series();
  const out = [];
  const cur = relativePsd(state.result.analysis.psd);
  out.push({ name: "Current", color: c.s1, x: Array.from(cur.freqs), y: Array.from(cur.power) });
  if (state.reference) {
    const ref = relativePsd(state.reference.analysis.psd);
    out.push({ name: "Healthy reference", color: c.s2, x: Array.from(ref.freqs), y: Array.from(ref.power), dash: [6, 4] });
  }
  if (state.imported) {
    const im = relativePsd(clipPsd(state.imported.psd));
    out.push({ name: state.imported.name, color: c.s3, x: Array.from(im.freqs), y: Array.from(im.power) });
  }
  return out;
}

function clipPsd(psd, fmin = 1, fmax = 45) {
  const idx = [];
  for (let k = 0; k < psd.freqs.length; k += 1) if (psd.freqs[k] >= fmin && psd.freqs[k] <= fmax) idx.push(k);
  return { freqs: Float64Array.from(idx, (k) => psd.freqs[k]), power: Float64Array.from(idx, (k) => psd.power[k]), df: psd.df };
}

function renderPsd() {
  const s = psdSeries();
  legend($("psdLegend"), s.map((x) => ({ name: x.name, color: x.color, dash: Boolean(x.dash) })));
  charts.lineChart($("psdChart"), { series: s, logY: true, xRange: [1, 45], bands: BANDS, xLabel: "Frequency (Hz)", yLabel: "Relative power", xUnit: "Hz", valueFormat: (v) => v.toExponential(2) });
}

function bandValues(result) {
  return Object.fromEntries(result.analysis.spectral.bands.map((b) => [b.id, b.relative]));
}

function renderBands() {
  const c = series();
  const cur = bandValues(state.result);
  const ser = [{ name: "Current", color: c.s1 }];
  const ref = state.reference ? bandValues(state.reference) : null;
  if (ref) ser.push({ name: "Healthy reference", color: c.s2 });
  const imp = state.imported?.bands ?? null;
  if (imp) ser.push({ name: state.imported.name, color: c.s3 });
  legend($("bandLegend"), ser.map((x) => ({ ...x, box: true })));
  charts.groupedBars($("bandChart"), {
    series: ser,
    groups: BANDS.map((b) => ({ label: b.symbol, tooltipLabel: `${b.name} ${b.min}–${b.max} Hz`, values: [cur[b.id], ref?.[b.id], imp?.[b.id]].slice(0, ser.length) })),
    max: 1,
    yFormat: (v) => `${Math.round(v * 100)}%`,
    valueFormat: (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : "—"),
  });
}

function renderBrain() {
  const r = state.result;
  if (!r) return;
  const m = BRAIN_METRICS[state.brainMetric];
  const values = m.get(r);
  const finite = values.filter(Number.isFinite);
  let [min, max] = m.range ?? [Math.min(...finite), Math.max(...finite)];
  if (!m.range && max - min < 1e-9) max = min + 1e-3;
  const regs = regions();
  const custom = state.params.pattern === "custom";
  $("brainSub").textContent = custom ? "Click regions to set vulnerability (0 → 0.5 → 1) · orange rings = vulnerability" : "Axial view · orange rings = regional vulnerability · click a region to highlight its trace";
  charts.brainMap($("brainChart"), {
    regions: regs,
    positions: positions(),
    values,
    min,
    max,
    W: r.net.W,
    vulnerability: r.net.vulnerability,
    selected: state.selectedRegion,
    format: m.fmt,
    legend: m.label,
    outline: !state.network,
    tooltip: (i) => {
      const reg = regs[i];
      const rg = r.analysis.regional[i];
      return `<div class="tt-title">${esc(reg.name ? `${reg.hemi === "L" ? "Left" : "Right"} ${reg.name}` : reg.label)}</div>
        <div class="tt-row">${esc(m.label)}<b>${m.fmt(values[i])}</b></div>
        <div class="tt-row tt-muted">Peak<b>${rg.peakFrequency.toFixed(1)} Hz</b></div>
        <div class="tt-row tt-muted">θ / α<b>${(rg.relative.theta * 100).toFixed(0)}% / ${(rg.relative.alpha * 100).toFixed(0)}%</b></div>
        <div class="tt-row tt-muted">Vulnerability<b>${r.net.vulnerability[i].toFixed(2)}</b></div>`;
    },
    onClick: (i) => {
      if (custom) {
        const v = state.customVulnerability[i];
        state.customVulnerability[i] = v === 0 ? 0.5 : v === 0.5 ? 1 : 0;
        r.net.vulnerability[i] = state.customVulnerability[i];
        renderBrain();
        onParamsChanged();
      } else {
        state.selectedRegion = state.selectedRegion === i ? null : i;
        renderBrain();
        renderTraces();
      }
    },
  });
}

function edgeLabel(edge) {
  const regs = regions();
  return `${regs[edge[0]].label}–${regs[edge[1]].label}`;
}

function renderMatrix() {
  const r = state.result;
  if (!r) return;
  const band = BANDS.find((b) => b.id === state.matrixBand);
  const entry = r.analysis.fc[band.id];
  const labels = regions().map((x) => x.label);
  const dividers = state.network ? null : [12];
  $("matrixBand").disabled = state.matrixKind === "sc";
  const measure = PARAMS.fcMeasure.options[r.params.fcMeasure];
  if (state.matrixKind === "fc") {
    let maxAbs = 0;
    entry.matrix.forEach((row, i) => row.forEach((v, j) => {
      if (i !== j) maxAbs = Math.max(maxAbs, Math.abs(v));
    }));
    maxAbs = Math.max(0.05, Math.min(1, maxAbs));
    $("matrixTitle").textContent = "Functional connectivity";
    $("matrixSub").textContent = `${measure} · ${band.name} · mean ${entry.mean.toFixed(3)}`;
    charts.heatmap($("matrixChart"), {
      matrix: entry.matrix.map((row, i) => Array.from(row, (v, j) => (i === j ? NaN : v))),
      min: -maxAbs, max: maxAbs, diverging: true, labels, dividers, legend: "FC",
      tooltip: (i, j, v) => (i === j ? labels[i] : `<div class="tt-title">${esc(labels[i])} ↔ ${esc(labels[j])}</div><div class="tt-row">${band.symbol} FC<b>${v.toFixed(3)}</b></div><div class="tt-row tt-muted">SC weight<b>${r.net.W[i][j].toFixed(3)}</b></div>`),
    });
  } else if (state.matrixKind === "mc") {
    const mc = entry.mc;
    $("matrixTitle").textContent = "Metaconnectivity";
    if (!mc?.mc) {
      $("matrixSub").textContent = "Too many edges to display; see viscosity values.";
      charts.setupCanvas($("matrixChart"));
      return;
    }
    $("matrixSub").textContent = `${band.name} · ${mc.edges} edges × ${mc.windows} windows · viscosity ${mc.viscosity.toFixed(4)} (chance ${mc.nullViscosity.toFixed(4)}, ratio ${mc.viscosityRatio.toFixed(2)})`;
    charts.heatmap($("matrixChart"), {
      matrix: mc.mc, min: -1, max: 1, diverging: true, legend: "edge–edge correlation",
      tooltip: (i, j, v) => `<div class="tt-title">${esc(edgeLabel(mc.edgeList[i]))}<br>× ${esc(edgeLabel(mc.edgeList[j]))}</div><div class="tt-row">MC<b>${v.toFixed(3)}</b></div>`,
    });
  } else if (state.matrixKind === "fcd") {
    const mc = entry.mc;
    $("matrixTitle").textContent = "FC dynamics";
    if (!mc?.fcd) return;
    const step = r.params.mcStep;
    $("matrixSub").textContent = `${band.name} · similarity of FC patterns between ${mc.windows} windows (${r.params.mcWindow} s, step ${step} s)`;
    charts.heatmap($("matrixChart"), {
      matrix: mc.fcd, min: -1, max: 1, diverging: true, legend: "window–window similarity",
      tooltip: (i, j, v) => `<div class="tt-title">t = ${(i * step).toFixed(1)} s vs ${(j * step).toFixed(1)} s</div><div class="tt-row">similarity<b>${v.toFixed(3)}</b></div>`,
    });
  } else {
    $("matrixTitle").textContent = "Effective structural connectivity";
    $("matrixSub").textContent = `After disintegration · density ${(r.net.summary.density * 100).toFixed(0)}% · strength ${(100 * r.net.summary.totalWeight / Math.max(1e-9, r.net.intactSummary.totalWeight)).toFixed(0)}% of intact`;
    charts.heatmap($("matrixChart"), {
      matrix: r.net.W, min: 0, max: 1, diverging: false, labels, dividers, legend: "SC weight",
      tooltip: (i, j, v) => `<div class="tt-title">${esc(labels[i])} ↔ ${esc(labels[j])}</div><div class="tt-row">Effective<b>${v.toFixed(3)}</b></div><div class="tt-row tt-muted">Intact<b>${r.net.intact[i][j].toFixed(3)}</b></div>`,
    });
  }
}

function renderTraces() {
  const r = state.result;
  if (!r) return;
  const win = Number($("traceWindow").value);
  const maxStart = Math.max(0, Math.floor(r.params.duration - win));
  const slider = $("traceStart");
  slider.max = String(maxStart);
  if (Number(slider.value) > maxStart) slider.value = String(maxStart);
  charts.eegTraces($("traceChart"), {
    channels: r.sim.eeg,
    fs: r.sim.fs,
    labels: regions().map((x) => x.label),
    start: Number(slider.value),
    seconds: Math.min(win, r.params.duration),
    highlight: state.selectedRegion,
    vulnerability: r.net.vulnerability,
  });
}

function renderHomeostasis() {
  const r = state.result;
  const c = series();
  const hz = r.sim.historyFs;
  const t = Array.from(r.sim.firingHistory, (_, i) => i / hz - r.sim.burnIn);
  const burn = [{ min: -r.sim.burnIn, max: 0, symbol: "burn-in" }];
  charts.lineChart($("firingChart"), {
    series: [{ name: "Firing", color: c.s1, x: t, y: smooth(Array.from(r.sim.firingHistory), 10), width: 1.5 }],
    bands: burn, yRange: [0, 5], xLabel: "", hLines: [{ y: r.firing.target, label: `ρ ${r.firing.target.toFixed(2)} Hz` }],
    xFormat: (v) => `t = ${v.toFixed(1)} s`, valueFormat: (v) => `${v.toFixed(2)} Hz`,
  });
  charts.lineChart($("c4Chart"), {
    series: [{ name: "C4", color: c.s1, x: t, y: Array.from(r.sim.c4History), width: 1.5 }],
    bands: burn, yZero: false, xLabel: "Time (s)", xFormat: (v) => `t = ${v.toFixed(1)} s`, valueFormat: (v) => v.toFixed(1),
  });
}

function smooth(arr, w) {
  const out = new Array(arr.length);
  let s = 0;
  for (let i = 0; i < arr.length; i += 1) {
    s += arr[i];
    if (i >= w) s -= arr[i - w];
    out[i] = s / Math.min(i + 1, w);
  }
  return out;
}

// ---------------------------------------------------------------- compare
function buildCompare() {
  const opts = SCENARIO_ORDER.map((k) => `<option value="${k}">${SCENARIOS[k].label}</option>`).join("");
  $("cmpRef").innerHTML = opts;
  $("cmpCond").innerHTML = `<option value="__current">Current settings</option>${opts}`;
  $("cmpRef").value = "healthy";
  $("cmpCond").value = "ad";
  $("cmpBrainMetric").innerHTML = ["peak", "thetaAlpha", "relAlpha", "relTheta", "fcStrength"].map((k) => `<option value="${k}">${BRAIN_METRICS[k].label}</option>`).join("");
  $("cmpFcBand").innerHTML = BANDS.map((b) => `<option value="${b.id}">${b.symbol} ${b.name}</option>`).join("");
  $("cmpFcBand").value = "alpha";
  $("cmpRun").addEventListener("click", runCompare);
  $("cmpBrainMetric").addEventListener("change", renderCompare);
  $("cmpFcBand").addEventListener("change", renderCompare);
}

function armParams(key) {
  const base = key === "__current" ? state.params : { ...defaultParams(), ...SCENARIOS[key].params };
  return sanitizeParams({ ...base, ...runSettings() });
}

async function runCompare() {
  pool.cancel("cmp");
  const refKey = $("cmpRef").value;
  const condKey = $("cmpCond").value;
  const nSeeds = Number($("cmpSeeds").value);
  const net = networkPayload();
  const arms = [armParams(refKey), armParams(condKey)];
  const total = 2 * nSeeds;
  let done = 0;
  $("cmpRun").disabled = true;
  $("cmpProgress").textContent = `0 / ${total} runs`;
  setStatus("Comparing…", true);
  try {
    const results = await Promise.all(arms.map((p) => Promise.all(Array.from({ length: nSeeds }, (_, i) => pool.run("run", { params: { ...p, seed: p.seed + i * 101 }, network: net }, { group: "cmp" }).then((r) => {
      done += 1;
      $("cmpProgress").textContent = `${done} / ${total} runs`;
      delete r.sim.eeg;
      return r;
    })))));
    state.compare = { refKey, condKey, nSeeds, ref: aggregate(results[0]), cond: aggregate(results[1]) };
    $("cmpEmpty").hidden = true;
    $("cmpResults").hidden = false;
    setStatus("Comparison done");
    renderCompare();
  } catch (error) {
    if (!error.cancelled) {
      console.error(error);
      toast(`Comparison failed: ${error.message}`);
    }
  } finally {
    $("cmpRun").disabled = false;
  }
}

function aggregate(runs) {
  const keys = Object.keys(runs[0].summary);
  const stats = Object.fromEntries(keys.map((k) => {
    const v = runs.map((r) => r.summary[k]);
    return [k, { mean: mean(v), sd: sd(v) }];
  }));
  const rel = runs.map((r) => relativePsd(r.analysis.psd));
  const psd = { freqs: rel[0].freqs, power: Float64Array.from(rel[0].power, (_, k) => mean(rel.map((p) => p.power[k]))) };
  const bands = Object.fromEntries(BANDS.map((b) => [b.id, mean(runs.map((r) => r.analysis.spectral.relative[b.id]))]));
  const regional = Object.fromEntries(["peak", "thetaAlpha", "relAlpha", "relTheta", "fcStrength"].map((k) => [k, (band) => {
    const prev = state.matrixBand;
    state.matrixBand = band;
    const arrays = runs.map((r) => BRAIN_METRICS[k].get(r));
    state.matrixBand = prev;
    return arrays[0].map((_, i) => mean(arrays.map((a) => a[i])));
  }]));
  const fc = Object.fromEntries(BANDS.map((b) => {
    const n = runs[0].analysis.fc[b.id].matrix.length;
    return [b.id, Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => mean(runs.map((r) => r.analysis.fc[b.id].matrix[i][j]))))];
  }));
  return { stats, psd, bands, regional, fc, net: runs[0].net, params: runs[0].params };
}

const TABLE_SECTIONS = [
  ["Spectrum", ["peakFrequency", "centroid", "slowingRatio", "thetaAlphaRatio", "rel_delta", "rel_theta", "rel_alpha", "rel_beta", "rel_gamma"]],
  ["Functional connectivity", BANDS.map((b) => `fc_${b.id}`)],
  ["Metaconnectivity", [...BANDS.map((b) => `visc_${b.id}`), "vratio_alpha", "vratio_beta"]],
  ["Homeostasis", ["firing", "c4", "firingError"]],
];

function renderCompare() {
  const cmp = state.compare;
  if (!cmp || state.tab !== "compare") return;
  const c = series();
  const refLabel = SCENARIOS[cmp.refKey].label;
  const condLabel = cmp.condKey === "__current" ? "Current settings" : SCENARIOS[cmp.condKey].label;
  const condSc = cmp.condKey === "__current" ? (state.scenario && !isModified() ? SCENARIOS[state.scenario] : null) : SCENARIOS[cmp.condKey];
  const mech = condSc?.mechanism ? `<b>${esc(condLabel)}</b> — ${esc(condSc.mechanism)}. ${esc(condSc.summary)}` : `<b>${esc(condLabel)}</b> vs <b>${esc(refLabel)}</b>.`;
  $("cmpMechanism").innerHTML = `<div class="note">${mech} Averaged over ${cmp.nSeeds} noise seed${cmp.nSeeds > 1 ? "s" : ""}.</div>`;

  const psdS = [
    { name: refLabel, color: c.s2, x: Array.from(cmp.ref.psd.freqs), y: Array.from(cmp.ref.psd.power), dash: [6, 4] },
    { name: condLabel, color: c.s1, x: Array.from(cmp.cond.psd.freqs), y: Array.from(cmp.cond.psd.power) },
  ];
  legend($("cmpPsdLegend"), psdS.map((x) => ({ name: x.name, color: x.color, dash: Boolean(x.dash) })));
  charts.lineChart($("cmpPsd"), { series: psdS, logY: true, xRange: [1, 45], bands: BANDS, xLabel: "Frequency (Hz)", yLabel: "Relative power", xUnit: "Hz", valueFormat: (v) => v.toExponential(2) });
  const barS = [{ name: refLabel, color: c.s2 }, { name: condLabel, color: c.s1 }];
  legend($("cmpBandLegend"), barS.map((x) => ({ ...x, box: true })));
  charts.groupedBars($("cmpBands"), {
    series: barS, max: 1,
    groups: BANDS.map((b) => ({ label: b.symbol, tooltipLabel: `${b.name} ${b.min}–${b.max} Hz`, values: [cmp.ref.bands[b.id], cmp.cond.bands[b.id]] })),
    yFormat: (v) => `${Math.round(v * 100)}%`, valueFormat: (v) => `${(v * 100).toFixed(1)}%`,
  });

  const expectations = Object.fromEntries((condSc?.expectations ?? []).map((e) => [e.metric, e]));
  const fmtStat = (k, st) => `${formatMetric(k, st.mean)}${cmp.nSeeds > 1 ? ` <span class="tt-muted">± ${formatMetric(k, st.sd).replace(/ .*/, "")}</span>` : ""}`;
  let html = `<thead><tr><th>Biomarker</th><th class="num">${esc(refLabel)}</th><th class="num">${esc(condLabel)}</th><th class="num">Change</th><th>Published finding</th><th>Verdict</th></tr></thead><tbody>`;
  for (const [title, keys] of TABLE_SECTIONS) {
    html += `<tr class="section"><td colspan="6">${title}</td></tr>`;
    for (const k of keys) {
      const a = cmp.ref.stats[k];
      const b = cmp.cond.stats[k];
      if (!a || !b) continue;
      const rel = (b.mean - a.mean) / Math.max(1e-9, Math.abs(a.mean));
      const e = expectations[k];
      let verdict = "";
      let finding = "";
      if (e) {
        const v = evaluateExpectation(e, a.mean, b.mean);
        verdict = `<span class="verdict ${v}">${{ match: "✓ reproduced", mismatch: "✗ opposite", weak: "– negligible" }[v]}</span>`;
        const ref = REFERENCES[e.ref];
        finding = `${e.direction === "up" ? "↑" : "↓"} ${esc(e.note)} <a href="${ref.url}" target="_blank" rel="noopener">${esc(ref.short)}</a>${e.exploratory ? " <i>(exploratory)</i>" : ""}`;
      }
      html += `<tr><td title="${esc(METRICS[k].help)}">${esc(METRICS[k].label)}</td><td class="num">${fmtStat(k, a)}</td><td class="num">${fmtStat(k, b)}</td><td class="num">${Number.isFinite(rel) ? `${rel >= 0 ? "+" : "−"}${Math.abs(rel * 100).toFixed(0)}%` : "—"}</td><td>${finding}</td><td>${verdict}</td></tr>`;
    }
  }
  $("cmpTable").innerHTML = `${html}</tbody>`;

  const bm = $("cmpBrainMetric").value;
  const band = $("cmpFcBand").value;
  const rv = cmp.ref.regional[bm](band);
  const cv = cmp.cond.regional[bm](band);
  const diff = cv.map((v, i) => v - rv[i]);
  const lim = Math.max(1e-6, ...diff.map(Math.abs));
  const m = BRAIN_METRICS[bm];
  const regs = regions();
  charts.brainMap($("cmpBrain"), {
    regions: regs, positions: positions(), values: diff, min: -lim, max: lim, diverging: true, W: cmp.cond.net.W,
    vulnerability: cmp.cond.net.vulnerability, format: (v) => (v > 0 ? "+" : "") + (Math.abs(v) < 0.01 ? v.toExponential(1) : v.toFixed(2)), legend: `Δ ${m.label}`, outline: !state.network,
    tooltip: (i) => `<div class="tt-title">${esc(regs[i].label)}</div><div class="tt-row">${esc(refLabel)}<b>${m.fmt(rv[i])}</b></div><div class="tt-row">${esc(condLabel)}<b>${m.fmt(cv[i])}</b></div>`,
  });
  const fa = cmp.ref.fc[band];
  const fb = cmp.cond.fc[band];
  const dm = fb.map((row, i) => row.map((v, j) => (i === j ? NaN : v - fa[i][j])));
  let dl = 0.02;
  dm.forEach((row) => row.forEach((v) => {
    if (Number.isFinite(v)) dl = Math.max(dl, Math.abs(v));
  }));
  const labels = regs.map((x) => x.label);
  charts.heatmap($("cmpFc"), {
    matrix: dm, min: -dl, max: dl, diverging: true, labels, dividers: state.network ? null : [12], legend: "Δ FC",
    tooltip: (i, j, v) => `<div class="tt-title">${esc(labels[i])} ↔ ${esc(labels[j])}</div><div class="tt-row">${esc(refLabel)}<b>${fa[i][j].toFixed(3)}</b></div><div class="tt-row">${esc(condLabel)}<b>${fb[i][j].toFixed(3)}</b></div><div class="tt-row">Δ<b>${Number.isFinite(v) ? v.toFixed(3) : "—"}</b></div>`,
  });
}

// ------------------------------------------------------------------ sweep
const SWEEP_METRICS = ["peakFrequency", "centroid", "slowingRatio", "rel_alpha", "rel_theta", "fc_alpha", "fc_theta", "fc_beta", "visc_alpha", "visc_beta", "vratio_beta", "firing", "firingError", "c4"];

function buildSweep() {
  const opts = SWEEPABLE.map((k) => `<option value="${k}">${PARAMS[k].label}</option>`).join("");
  $("swX").innerHTML = opts;
  $("swY").innerHTML = opts;
  $("swX").value = "integrity";
  $("swY").value = "rho";
  $("swMetric").innerHTML = SWEEP_METRICS.map((k) => `<option value="${k}">${METRICS[k].label}</option>`).join("");
  const setRange = (axis) => {
    const k = $(`sw${axis}`).value;
    $(`sw${axis}min`).value = PARAMS[k].min;
    $(`sw${axis}max`).value = PARAMS[k].max;
  };
  $("swX").addEventListener("change", () => setRange("X"));
  $("swY").addEventListener("change", () => setRange("Y"));
  $("swXmin").value = 0.4;
  $("swXmax").value = 1.1;
  $("swYmin").value = 3;
  $("swYmax").value = 4.6;
  $("swMetric").addEventListener("change", renderSweep);
  $("swRun").addEventListener("click", runSweep);
  $("swCancel").addEventListener("click", () => {
    pool.cancel("sweep");
    $("swProgress").textContent = "Cancelled";
  });
  $("swExport").addEventListener("click", exportSweep);
}

async function runSweep() {
  pool.cancel("sweep");
  const xk = $("swX").value;
  const yk = $("swY").value;
  if (xk === yk) {
    toast("Choose two different parameters.");
    return;
  }
  const n = Number($("swRes").value);
  const lin = (a, b) => Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
  const xs = lin(Number($("swXmin").value), Number($("swXmax").value)).map((v) => sanitizeParams({ [xk]: v })[xk]);
  const ys = lin(Number($("swYmin").value), Number($("swYmax").value)).map((v) => sanitizeParams({ [yk]: v })[yk]);
  const withMc = $("swMc").checked;
  const duration = Number($("swDur").value);
  const net = networkPayload();
  const cells = Array.from({ length: n }, () => new Array(n).fill(null));
  state.sweep = { xk, yk, xs, ys, cells, base: { ...state.params }, done: 0, total: n * n, withMc, duration };
  $("swRun").disabled = true;
  $("swCancel").disabled = false;
  $("swExport").disabled = true;
  setStatus("Sweeping…", true);
  const t0 = performance.now();
  const tasks = [];
  ys.forEach((y, yi) => xs.forEach((x, xi) => {
    const params = sanitizeParams({ ...state.params, [xk]: x, [yk]: y, duration });
    tasks.push(pool.run("evaluate", { params, network: net, options: { skipMc: !withMc } }, { group: "sweep" }).then((r) => {
      cells[yi][xi] = r.summary;
      state.sweep.done += 1;
      const frac = state.sweep.done / state.sweep.total;
      $("swBar").style.width = `${frac * 100}%`;
      const eta = ((performance.now() - t0) / state.sweep.done) * (state.sweep.total - state.sweep.done) / 1000;
      $("swProgress").textContent = `${state.sweep.done} / ${state.sweep.total} · ~${Math.ceil(eta)} s left`;
      renderSweep();
    }));
  }));
  try {
    await Promise.all(tasks);
    $("swProgress").textContent = `Done in ${((performance.now() - t0) / 1000).toFixed(1)} s`;
    $("swExport").disabled = false;
    setStatus("Sweep done");
  } catch (error) {
    if (!error.cancelled) toast(`Sweep failed: ${error.message}`);
    setStatus("Sweep stopped");
  } finally {
    $("swRun").disabled = false;
    $("swCancel").disabled = true;
  }
}

function renderSweep() {
  const sw = state.sweep;
  if (!sw || state.tab !== "sweep") return;
  const metric = $("swMetric").value;
  const m = METRICS[metric];
  if (metric.startsWith("visc") || metric.startsWith("vratio")) {
    if (!sw.withMc) {
      $("swSub").textContent = "Viscosity needs the Metaconnectivity option — re-run the sweep with it ticked.";
    }
  }
  // Rows top-to-bottom = high-to-low y.
  const rows = sw.ys.map((_, yi) => sw.xs.map((__, xi) => sw.cells[yi][xi]?.[metric] ?? NaN)).reverse();
  const finite = rows.flat().filter(Number.isFinite);
  const min = finite.length ? Math.min(...finite) : 0;
  let max = finite.length ? Math.max(...finite) : 1;
  if (max - min < 1e-9) max = min + 1e-3;
  const yLabels = sw.ys.map((v) => formatParam(sw.yk, v)).reverse();
  const xLabels = sw.xs.map((v) => formatParam(sw.xk, v));
  $("swTitle").textContent = `${m.label} across ${PARAMS[sw.xk].label} × ${PARAMS[sw.yk].label}`;
  if (sw.withMc || !(metric.startsWith("visc") || metric.startsWith("vratio"))) {
    $("swSub").textContent = `${sw.xs.length}×${sw.ys.length} grid · ${sw.duration} s per run · other parameters from the sidebar at sweep start`;
  }
  charts.heatmap($("swChart"), {
    matrix: rows, min, max, diverging: false, rowLabels: yLabels, colLabels: xLabels, xTitle: PARAMS[sw.xk].label, yTitle: PARAMS[sw.yk].label, legend: m.label,
    tooltip: (i, j, v) => `<div class="tt-title">${esc(PARAMS[sw.xk].label)} ${xLabels[j]}<br>${esc(PARAMS[sw.yk].label)} ${yLabels[i]}</div><div class="tt-row">${esc(m.label)}<b>${formatMetric(metric, v)}</b></div><div class="tt-row tt-muted">Click to simulate</div>`,
    onClick: (i, j) => {
      const yi = sw.ys.length - 1 - i;
      state.params = sanitizeParams({ ...sw.base, [sw.xk]: sw.xs[j], [sw.yk]: sw.ys[yi] });
      state.scenario = null;
      syncSidebar();
      selectTab("simulate");
      runMain();
    },
  });
}

function exportSweep() {
  const sw = state.sweep;
  if (!sw) return;
  const keys = Object.keys(sw.cells[0][0] ?? {});
  const rows = [];
  sw.ys.forEach((y, yi) => sw.xs.forEach((x, xi) => rows.push([x, y, ...keys.map((k) => sw.cells[yi][xi]?.[k])])));
  download(`sweep_${sw.xk}_${sw.yk}.csv`, toCsv([sw.xk, sw.yk, ...keys], rows));
}

// -------------------------------------------------------------------- fit
function buildFit() {
  const defaults = new Set(["rho", "coupling", "integrity"]);
  $("fitKeys").innerHTML = FITTABLE.map((k) => `<label class="toggle"><input type="checkbox" value="${k}" ${defaults.has(k) ? "checked" : ""}/> ${PARAMS[k].label}</label>`).join("");
  $("fitPsdFile").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const psd = parsePsdCsv(await file.text());
      setImported({ name: file.name, psd, kind: "psd" });
    } catch (error) {
      toast(`Could not read spectrum: ${error.message}`, 5000);
    }
    e.target.value = "";
  });
  $("fitTsFile").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const fsVal = Number($("fitFs").value) || null;
      const ts = parseTimeSeriesCsv(await file.text(), fsVal);
      setStatus("Analysing data…", true);
      const res = await pool.run("analyze", { channels: ts.channels, fs: ts.fs, options: { fcMeasure: state.params.fcMeasure, mcWindow: state.params.mcWindow, mcStep: state.params.mcStep } }, { group: "data" });
      setImported({ name: file.name, psd: res.analysis.psd, kind: "ts", summary: res.summary, channels: ts.channels.length, seconds: ts.seconds, fs: ts.fs });
      setStatus("Data analysed");
    } catch (error) {
      setStatus("Import failed");
      toast(`Could not read time series: ${error.message}`, 5000);
    }
    e.target.value = "";
  });
  $("fitDemo").addEventListener("click", async () => {
    // Healthy settings with hidden global mechanisms: a fair, recoverable test.
    const hidden = sanitizeParams({ ...defaultParams(), ...SCENARIOS.healthy.params, rho: 3.4 + Math.random() * 0.5, coupling: 0.4 + Math.random() * 0.6, integrity: 0.6 + Math.random() * 0.4, seed: 500 + Math.floor(Math.random() * 400), duration: 60 });
    setStatus("Simulating demo patient…", true);
    try {
      const r = await pool.run("evaluate", { params: hidden, network: networkPayload(), options: { skipMc: true } }, { group: "data" });
      applyScenario("healthy", false);
      setImported({ name: "Demo patient", psd: r.psd, kind: "demo", summary: r.summary, hidden });
      setStatus("Demo patient ready");
      toast("Demo patient: healthy model with hidden ρ, coupling and integrity. The sidebar was reset to Healthy adult — fit those three parameters.", 6000);
    } catch (error) {
      toast(`Demo failed: ${error.message}`);
    }
  });
  $("fitRun").addEventListener("click", runFit);
  $("fitCancel").addEventListener("click", () => {
    if (state.fit) state.fit.stop = true;
    pool.cancel("fit");
  });
  $("fitApply").addEventListener("click", () => {
    if (!state.fit?.best) return;
    state.params = sanitizeParams({ ...state.params, ...state.fit.best.params, duration: state.params.duration, seed: state.params.seed });
    state.scenario = null;
    syncSidebar();
    selectTab("simulate");
    runMain();
  });
}

function setImported(data) {
  const psd = clipPsd(data.psd);
  if (psd.freqs.length < 5) {
    toast("The spectrum must cover 1–45 Hz.");
    return;
  }
  const bands = {};
  let total = 0;
  for (let k = 0; k < psd.freqs.length; k += 1) total += psd.power[k];
  for (const b of BANDS) {
    let s = 0;
    for (let k = 0; k < psd.freqs.length; k += 1) if (psd.freqs[k] >= b.min && psd.freqs[k] < b.max) s += psd.power[k];
    bands[b.id] = total > 0 ? s / total : 0;
  }
  state.imported = { ...data, psd, bands };
  state.fit = null;
  $("fitRun").disabled = false;
  $("fitApply").disabled = true;
  $("fitTable").innerHTML = "";
  $("fitSub").textContent = "—";
  const s = data.summary;
  const rows = s ? ["peakFrequency", "slowingRatio", "rel_theta", "rel_alpha", "fc_alpha", "visc_beta"].filter((k) => Number.isFinite(s[k])).map((k) => `<tr><td>${METRICS[k].label}</td><td class="num">${formatMetric(k, s[k])}</td></tr>`).join("") : "";
  $("fitDataInfo").innerHTML = `<b>${esc(data.name)}</b> · ${data.kind === "ts" ? `${data.channels} channels · ${data.seconds.toFixed(0)} s · ${data.fs.toFixed(0)} Hz` : data.kind === "demo" ? "simulated, parameters hidden" : `${psd.freqs.length} frequency bins`}${rows ? `<table class="data-table">${rows}</table>` : ""}`;
  $("fitProgress").textContent = "Ready to fit. Parameters not selected stay at their sidebar values.";
  renderFitPsd();
  if (state.result) renderSimulate();
}

function renderFitPsd() {
  if (state.tab !== "fit") return;
  const c = series();
  const s = [];
  if (state.imported) {
    const im = relativePsd(state.imported.psd);
    s.push({ name: state.imported.name, color: c.s3, x: Array.from(im.freqs), y: Array.from(im.power) });
  }
  if (state.fit?.bestPsd) s.push({ name: "Best model", color: c.s1, x: Array.from(state.fit.bestPsd.freqs), y: Array.from(state.fit.bestPsd.power) });
  else if (state.result) {
    const cur = relativePsd(state.result.analysis.psd);
    s.push({ name: "Current model", color: c.s1, x: Array.from(cur.freqs), y: Array.from(cur.power), dash: [6, 4] });
  }
  legend($("fitLegend"), s.map((x) => ({ name: x.name, color: x.color, dash: Boolean(x.dash) })));
  if (!s.length) {
    charts.setupCanvas($("fitPsd"));
    return;
  }
  charts.lineChart($("fitPsd"), { series: s, logY: true, xRange: [1, 45], bands: BANDS, xLabel: "Frequency (Hz)", yLabel: "Relative power", xUnit: "Hz", valueFormat: (v) => v.toExponential(2) });
}

async function runFit() {
  if (!state.imported) return;
  const keys = [...$("fitKeys").querySelectorAll("input:checked")].map((i) => i.value);
  if (!keys.length) {
    toast("Select at least one parameter to fit.");
    return;
  }
  pool.cancel("fit");
  const target = state.imported.psd;
  const duration = Number($("fitDur").value);
  const generations = Number($("fitGen").value);
  const population = Number($("fitPop").value);
  const net = networkPayload();
  const start = { ...state.params };
  const psdCache = new Map();
  state.fit = { keys, start, stop: false, best: null, bestPsd: null, history: [] };
  const fit = state.fit;
  $("fitRun").disabled = true;
  $("fitCancel").disabled = false;
  $("fitApply").disabled = true;
  setStatus("Fitting…", true);
  let evals = 0;
  const totalEvals = generations * population;
  try {
    const result = await crossEntropyFit({
      keys, start, population, generations, seed: Date.now() & 0xffff,
      shouldStop: () => fit.stop,
      evaluateBatch: (sets) => Promise.all(sets.map((p) => pool.run("evaluate", { params: { ...p, duration }, network: net, options: { skipMc: true, bands: [ALPHA] } }, { group: "fit" }).then((r) => {
        evals += 1;
        $("fitBar").style.width = `${(evals / totalEvals) * 100}%`;
        const loss = spectralLoss(r.psd, target);
        psdCache.set(JSON.stringify(keys.map((k) => p[k])), r.psd);
        return loss;
      }))),
      onProgress: ({ generation, best, bestParams, history }) => {
        fit.best = { loss: best, params: bestParams };
        fit.bestPsd = psdCache.get(JSON.stringify(keys.map((k) => bestParams[k])));
        fit.history = history;
        $("fitProgress").textContent = `Generation ${generation} / ${generations} · best loss ${best.toFixed(4)}`;
        renderFitResult();
      },
    });
    fit.best = { loss: result.loss, params: result.params };
    $("fitProgress").textContent = `Finished · best loss ${result.loss.toFixed(4)} (mean squared log₁₀ difference)`;
    $("fitApply").disabled = false;
    setStatus("Fit done");
    renderFitResult();
  } catch (error) {
    if (!error.cancelled) toast(`Fit failed: ${error.message}`);
    else if (fit.best) $("fitApply").disabled = false;
    setStatus("Fit stopped");
  } finally {
    $("fitRun").disabled = false;
    $("fitCancel").disabled = true;
  }
}

function renderFitResult() {
  const fit = state.fit;
  if (!fit?.best || state.tab !== "fit") return;
  const hidden = state.imported?.hidden;
  $("fitSub").textContent = `Loss ${fit.best.loss.toFixed(4)} · ${fit.history.length} generation(s)`;
  let rowsHtml = fit.keys.map((k) => `<tr><td>${PARAMS[k].label}</td><td class="num">${formatParam(k, fit.start[k])}</td><td class="num"><b>${formatParam(k, fit.best.params[k])}</b></td>${hidden ? `<td class="num">${formatParam(k, hidden[k])}</td>` : ""}</tr>`).join("");
  if (fit.keys.includes("coupling") && fit.keys.includes("integrity")) {
    // K and global integrity enter the model only as a product, so only the
    // product is identifiable from data.
    const eff = (p) => (p.coupling * p.integrity).toFixed(2);
    rowsHtml += `<tr><td title="Coupling and global integrity multiply each other in the model, so only their product is identifiable.">Effective coupling K × integrity <i>(identifiable)</i></td><td class="num">${eff(fit.start)}</td><td class="num"><b>${eff(fit.best.params)}</b></td>${hidden ? `<td class="num">${eff(hidden)}</td>` : ""}</tr>`;
  }
  $("fitTable").innerHTML = `<thead><tr><th>Parameter</th><th class="num">Start</th><th class="num">Fitted</th>${hidden ? '<th class="num">Hidden truth</th>' : ""}</tr></thead><tbody>${rowsHtml}</tbody>`;
  const c = series();
  const h = fit.history;
  const lossSeries = [
    { name: "Best so far", color: c.s1, x: h.map((x) => x.generation), y: h.map((x) => x.best) },
    { name: "Generation median", color: c.s2, x: h.map((x) => x.generation), y: h.map((x) => x.median), dash: [6, 4] },
  ];
  legend($("fitLossLegend"), lossSeries.map((x) => ({ name: x.name, color: x.color, dash: Boolean(x.dash) })));
  charts.lineChart($("fitLoss"), {
    series: lossSeries, integerX: true,
    xRange: [1, Math.max(2, h.length)], xLabel: "Generation", xFormat: (v) => `Generation ${v}`, valueFormat: (v) => v.toFixed(4),
  });
  renderFitPsd();
}

// ------------------------------------------------------------ connectome
function buildConnectome() {
  $("scFile").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const { matrix, labels } = parseMatrixCsv(await file.text());
      const { normaliseMatrix } = await import("./model/connectome.js");
      const sc = normaliseMatrix(matrix);
      state.network = { name: file.name, regions: labels.map((l) => ({ label: l, key: l })), sc };
      state.customVulnerability = new Array(labels.length).fill(0);
      if (state.params.pattern === "ad" || state.params.pattern === "bvftd") state.params.pattern = "none";
      state.selectedRegion = null;
      $("connectomeInfo").textContent = `Custom: ${file.name} (${labels.length} regions, symmetrised and scaled to max 1).`;
      syncSidebar();
      runMain();
    } catch (error) {
      toast(`Could not read matrix: ${error.message}`, 5000);
    }
    e.target.value = "";
  });
  $("scReset").addEventListener("click", () => {
    state.network = null;
    state.customVulnerability = new Array(REGIONS.length).fill(0);
    state.selectedRegion = null;
    $("connectomeInfo").textContent = "Default 24-region synthetic connectome (anatomically informed; not patient data).";
    syncSidebar();
    runMain();
  });
}

// --------------------------------------------------------- tabs & chrome
function selectTab(tab) {
  state.tab = tab;
  document.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
  document.querySelectorAll(".view").forEach((v) => {
    v.hidden = v.id !== `view-${tab}`;
  });
  updateHash();
  requestAnimationFrame(renderActive);
}

function renderActive() {
  if (state.tab === "simulate") renderSimulate();
  else if (state.tab === "compare") renderCompare();
  else if (state.tab === "sweep") renderSweep();
  else if (state.tab === "fit") {
    renderFitPsd();
    renderFitResult();
  }
}

function updateHash() {
  const cv = state.customVulnerability.some((v) => v > 0) && !state.network ? state.customVulnerability.join(",") : "";
  const hash = encodeState(state.params, { tab: state.tab === "simulate" ? "" : state.tab, scenario: state.scenario && !isModified() ? state.scenario : "", cv });
  history.replaceState(null, "", hash ? `#${hash}` : location.pathname + location.search);
}

function restoreFromHash() {
  if (!location.hash) return false;
  const { params, raw } = decodeState(location.hash);
  state.params = params;
  state.scenario = raw.scenario && SCENARIOS[raw.scenario] ? raw.scenario : null;
  if (raw.cv) {
    const v = raw.cv.split(",").map(Number);
    if (v.length === REGIONS.length && v.every(Number.isFinite)) state.customVulnerability = v;
  }
  if (raw.tab && ["compare", "sweep", "fit", "guide"].includes(raw.tab)) state.tab = raw.tab;
  return true;
}

function buildChrome() {
  document.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => selectTab(b.dataset.tab)));
  $("runButton").addEventListener("click", runMain);
  $("shareButton").addEventListener("click", async () => {
    updateHash();
    try {
      await navigator.clipboard.writeText(location.href);
      toast(state.network ? "Link copied (custom connectomes are not included in links)." : "Link copied to clipboard.");
    } catch {
      toast("Copy the address bar to share these settings.");
    }
  });
  const menu = $("exportMenu");
  $("exportButton").addEventListener("click", (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
    $("exportButton").setAttribute("aria-expanded", String(!menu.hidden));
  });
  document.addEventListener("click", () => {
    menu.hidden = true;
    $("exportButton").setAttribute("aria-expanded", "false");
  });
  menu.addEventListener("click", (e) => {
    const kind = e.target.dataset.export;
    if (kind) exportResult(kind);
  });
  $("themeButton").addEventListener("click", () => {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    root.dataset.theme = dark ? "light" : "dark";
    try {
      localStorage.setItem("eeglab-theme", root.dataset.theme);
    } catch {
      /* storage unavailable */
    }
    renderActive();
  });
  try {
    const saved = localStorage.getItem("eeglab-theme");
    if (saved) document.documentElement.dataset.theme = saved;
  } catch {
    /* storage unavailable */
  }
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", renderActive);
  let resizeTimer = 0;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(renderActive, 120);
  }).observe($("main"));
  $("refList").innerHTML = Object.values(REFERENCES).map((r) => `<li>${esc(r.full)} <a href="${r.url}" target="_blank" rel="noopener">${esc(r.url.replace("https://", ""))}</a></li>`).join("");
}

function exportResult(kind) {
  const r = state.result;
  if (kind === "params") {
    download("parameters.json", JSON.stringify({ params: state.params, scenario: state.scenario, customVulnerability: state.customVulnerability }, null, 2), "application/json");
    return;
  }
  if (!r) {
    toast("Run a simulation first.");
    return;
  }
  const labels = regions().map((x) => x.label);
  if (kind === "summary") {
    const ref = state.reference?.summary ?? {};
    const keys = Object.keys(METRICS).filter((k) => k in r.summary);
    download("biomarkers.csv", toCsv(["metric", "label", "value", "healthy_reference"], keys.map((k) => [k, METRICS[k].label, r.summary[k], ref[k]])));
  } else if (kind === "psd") {
    const cur = r.analysis.psd;
    const ref = state.reference?.analysis.psd;
    download("power_spectrum.csv", toCsv(["frequency_hz", "power", "relative_power", ...(ref ? ["healthy_power"] : [])], Array.from(cur.freqs, (f, k) => [f, cur.power[k], relativePsd(cur).power[k], ...(ref ? [ref.power[k]] : [])])));
  } else if (kind === "fc") {
    const m = r.analysis.fc[state.matrixBand].matrix;
    download(`fc_${state.matrixBand}_${r.params.fcMeasure}.csv`, toCsv(["region", ...labels], m.map((row, i) => [labels[i], ...Array.from(row)])));
  } else if (kind === "eeg") {
    if (!r.sim.eeg) return;
    const n = r.sim.eeg[0].length;
    const rows = Array.from({ length: n }, (_, t) => [t / r.sim.fs, ...r.sim.eeg.map((ch) => ch[t])]);
    download("source_eeg.csv", toCsv(["time", ...labels], rows));
  } else if (kind === "json") {
    const out = {
      generator: "EEG Dementias Model Lab",
      params: r.params,
      summary: r.summary,
      regions: labels,
      psd: { freqs: Array.from(r.analysis.psd.freqs), power: Array.from(r.analysis.psd.power) },
      regional: r.analysis.regional,
      fc: Object.fromEntries(Object.entries(r.analysis.fc).map(([b, e]) => [b, { mean: e.mean, matrix: e.matrix.map((row) => Array.from(row)), viscosity: e.mc?.viscosity, viscosityRatio: e.mc?.viscosityRatio }])),
      structural: r.net.W.map((row) => Array.from(row)),
      vulnerability: Array.from(r.net.vulnerability),
      rho: Array.from(r.net.rho),
    };
    download("run.json", JSON.stringify(out), "application/json");
  }
}

// ------------------------------------------------------------------- init
function init() {
  buildSidebar();
  buildSimulateControls();
  buildCompare();
  buildSweep();
  buildFit();
  buildConnectome();
  buildChrome();
  const restored = restoreFromHash();
  if (!restored) applyScenario("healthy", false);
  syncSidebar();
  selectTab(state.tab);
  if (!pool.available) toast("Web Workers unavailable — running on the main thread (serve over http:// for best performance).", 5000);
  runMain();
}

init();

// Expose for debugging and automated checks.
window.__lab = { state, pool, runMain, selectTab };
