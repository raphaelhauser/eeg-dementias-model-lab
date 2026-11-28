import { test } from "node:test";
import assert from "node:assert/strict";
import { REGIONS, buildDefaultConnectome, perturbConnectome, atrophyVector, meanStrength, ATROPHY_PATTERNS } from "../src/model/connectome.js";
import { PARAMS, defaultParams, sanitizeParams } from "../src/model/params.js";
import { runSimulation, runModel, prepareNetwork } from "../src/pipeline.js";
import { encodeState, decodeState, parsePsdCsv, parseTimeSeriesCsv, parseMatrixCsv, toCsv } from "../src/io.js";

test("default connectome is symmetric, normalised and anatomically structured", () => {
  const W = buildDefaultConnectome();
  const n = REGIONS.length;
  assert.equal(W.length, 24);
  let max = 0;
  for (let i = 0; i < n; i += 1) {
    assert.equal(W[i][i], 0);
    for (let j = 0; j < n; j += 1) {
      assert.equal(W[i][j], W[j][i]);
      max = Math.max(max, W[i][j]);
    }
  }
  assert.equal(max, 1);
  const idx = (label) => REGIONS.findIndex((r) => r.label === label);
  // Homotopic PCC link is strong; hippocampal commissure is weak.
  assert.ok(W[idx("L PCC")][idx("R PCC")] > W[idx("L HIP")][idx("R HIP")]);
  // Long heterotopic interhemispheric links are absent.
  assert.equal(W[idx("L OCC")][idx("R dlPFC")], 0);
  // Cingulum tract makes ACC-PCC stronger than ACC-OCC.
  assert.ok(W[idx("L ACC")][idx("L PCC")] > W[idx("L ACC")][idx("L OCC")]);
});

test("disintegration only removes weight, and targets vulnerable regions", () => {
  const W = buildDefaultConnectome();
  const v = atrophyVector("ad");
  const damaged = perturbConnectome(W, { integrity: 1, severity: 0.8, vulnerability: v });
  assert.ok(meanStrength(damaged) < meanStrength(W));
  const hip = REGIONS.findIndex((r) => r.label === "L HIP");
  const occ = REGIONS.findIndex((r) => r.label === "L OCC");
  const lossHip = 1 - damaged[hip].reduce((a, b) => a + b, 0) / W[hip].reduce((a, b) => a + b, 0);
  const lossOcc = 1 - damaged[occ].reduce((a, b) => a + b, 0) / W[occ].reduce((a, b) => a + b, 0);
  assert.ok(lossHip > lossOcc + 0.3, `hip ${lossHip} occ ${lossOcc}`);
  for (const key of Object.keys(ATROPHY_PATTERNS)) assert.equal(atrophyVector(key).length, 24);
});

test("regional E/I shift lowers ρ only where the pattern is vulnerable", () => {
  const p = sanitizeParams({ pattern: "bvftd", eiShift: -1, rho: 4 });
  const net = prepareNetwork(p);
  const ofc = REGIONS.findIndex((r) => r.label === "R OFC");
  const occ = REGIONS.findIndex((r) => r.label === "R OCC");
  assert.ok(Math.abs(net.rho[ofc] - 3) < 1e-9);
  assert.ok(Math.abs(net.rho[occ] - 4) < 1e-9);
});

test("parameters sanitise, clamp and survive URL round-trips", () => {
  const p = sanitizeParams({ coupling: "99", pattern: "nope", plasticity: "false", seed: "12" });
  assert.equal(p.coupling, PARAMS.coupling.max);
  assert.equal(p.pattern, "none");
  assert.equal(p.plasticity, false);
  assert.equal(p.seed, 12);
  const hash = encodeState(p, { tab: "compare" });
  const back = decodeState(hash);
  assert.deepEqual(back.params, p);
  assert.equal(back.raw.tab, "compare");
  assert.equal(encodeState(defaultParams()), "");
});

test("simulation is deterministic for a seed and stays finite at range extremes", () => {
  const a = runSimulation({ duration: 10, seed: 3 });
  const b = runSimulation({ duration: 10, seed: 3 });
  assert.deepEqual(Array.from(a.sim.eeg[5].slice(0, 200)), Array.from(b.sim.eeg[5].slice(0, 200)));
  const corners = [
    { coupling: PARAMS.coupling.max, integrity: PARAMS.integrity.max, rho: PARAMS.rho.max, drive: PARAMS.drive.max, noise: PARAMS.noise.max },
    { coupling: 0, integrity: PARAMS.integrity.min, rho: PARAMS.rho.min, drive: PARAMS.drive.min, noise: 0, alphaMix: 0 },
    { plasticity: false, coupling: PARAMS.coupling.max, alphaMix: 1, eiShift: PARAMS.eiShift.min, pattern: "ad", severity: 1 },
  ];
  for (const c of corners) {
    const r = runSimulation({ duration: 10, ...c });
    assert.equal(r.sim.diverged, false, JSON.stringify(c));
    for (const ch of r.sim.eeg) assert.ok(ch.every(Number.isFinite));
  }
});

test("inhibitory plasticity drives firing to its target in weakly oscillating regimes", () => {
  // In strongly oscillating (theta) regimes the ISP rule, which weights the
  // firing error by interneuron activity, settles below rho; the UI reports
  // this as "Firing − target".
  for (const [alphaMix, rho] of [[0.7, 3.5], [0.9, 4.4], [0.5, 3]]) {
    const r = runSimulation({ duration: 10, alphaMix, rho });
    const fr = r.sim.meanFiring.reduce((a, b) => a + b, 0) / r.sim.meanFiring.length;
    assert.ok(Math.abs(fr - rho) < 0.25, `alphaMix ${alphaMix} rho ${rho} firing ${fr}`);
  }
  const off = runSimulation({ duration: 10, plasticity: false });
  assert.ok(off.sim.meanC4.every((c) => Math.abs(c - off.sim.meanC4[0]) < 1e-9), "C4 frozen without plasticity");
});

test("runModel returns a complete summary", () => {
  const r = runModel({ duration: 15 });
  for (const key of ["peakFrequency", "slowingRatio", "rel_alpha", "fc_alpha", "visc_beta", "vratio_alpha", "firing", "c4"]) {
    assert.ok(Number.isFinite(r.summary[key]), key);
  }
  assert.equal(r.analysis.fc.alpha.matrix.length, 24);
  assert.equal(r.analysis.regional.length, 24);
});

test("custom networks run with circle layout and uniform/custom patterns", () => {
  const n = 6;
  const sc = Array.from({ length: n }, (_, i) => Float64Array.from({ length: n }, (_, j) => (i === j ? 0 : Math.abs(i - j) === 1 ? 1 : 0.1)));
  const regions = Array.from({ length: n }, (_, i) => ({ label: `R${i + 1}`, key: `R${i + 1}` }));
  const r = runModel({ duration: 10, pattern: "custom", severity: 0.5 }, { regions, sc, customVulnerability: [1, 0, 0, 0, 0, 1] });
  assert.equal(r.analysis.fc.alpha.matrix.length, n);
  assert.ok(r.net.W[0][1] < sc[0][1]);
});

test("CSV import: PSD, time series and matrices", () => {
  const psd = parsePsdCsv("freq,power\n" + Array.from({ length: 40 }, (_, i) => `${i + 1},${i === 9 ? 10 : 1}`).join("\n"));
  assert.equal(psd.freqs.length, 40);
  assert.equal(psd.power[9], 10);
  assert.throws(() => parsePsdCsv("1,2\n2,3"));
  const ts = parseTimeSeriesCsv("time,a,b\n" + Array.from({ length: 200 }, (_, i) => `${i / 100},${Math.sin(i)},${Math.cos(i)}`).join("\n"));
  assert.equal(ts.channels.length, 2);
  assert.ok(Math.abs(ts.fs - 100) < 1e-6);
  assert.throws(() => parseTimeSeriesCsv("a,b\n" + Array.from({ length: 100 }, () => "1,2").join("\n")));
  const m = parseMatrixCsv(",A,B,C\nA,0,1,2\nB,1,0,3\nC,2,3,0");
  assert.deepEqual(m.labels, ["A", "B", "C"]);
  assert.equal(m.matrix[2][1], 3);
  const plain = parseMatrixCsv("0,1,1\n1,0,1\n1,1,0");
  assert.equal(plain.labels[0], "R1");
  assert.throws(() => parseMatrixCsv("0,1\n1,0"));
  assert.equal(toCsv(["a", "b"], [[1, "x,y"]]), 'a,b\n1,"x,y"');
});
