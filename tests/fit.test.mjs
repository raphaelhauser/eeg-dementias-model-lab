import { test } from "node:test";
import assert from "node:assert/strict";
import { crossEntropyFit, spectralLoss, normalise, denormalise } from "../src/fit.js";
import { defaultParams } from "../src/model/params.js";

test("normalise/denormalise round-trip respects parameter steps", () => {
  for (const [k, v] of [["rho", 3.35], ["coupling", 0.42], ["integrity", 0.7]]) {
    assert.ok(Math.abs(denormalise(k, normalise(k, v)) - v) < 1e-9, k);
  }
});

test("spectral loss is zero for identical spectra and grows with a shifted peak", () => {
  const freqs = Float64Array.from({ length: 180 }, (_, i) => 0.25 * (i + 4));
  const peak = (f0) => ({ freqs, power: Float64Array.from(freqs, (f) => 1 / f + Math.exp(-((f - f0) ** 2) / 2)), df: 0.25 });
  assert.ok(spectralLoss(peak(10), peak(10)) < 1e-12);
  assert.ok(spectralLoss(peak(10), peak(7)) > spectralLoss(peak(10), peak(9.5)));
});

test("cross-entropy fit recovers a known optimum of a cheap objective", async () => {
  const target = { rho: 3.2, coupling: 1.1 };
  const result = await crossEntropyFit({
    keys: ["rho", "coupling"],
    start: defaultParams(),
    population: 24,
    generations: 12,
    evaluateBatch: async (sets) => sets.map((p) => (normalise("rho", p.rho) - normalise("rho", target.rho)) ** 2 + (normalise("coupling", p.coupling) - normalise("coupling", target.coupling)) ** 2),
  });
  assert.ok(Math.abs(result.params.rho - target.rho) < 0.15, `rho ${result.params.rho}`);
  assert.ok(Math.abs(result.params.coupling - target.coupling) < 0.15, `K ${result.params.coupling}`);
  assert.ok(result.history.length === 12);
});
