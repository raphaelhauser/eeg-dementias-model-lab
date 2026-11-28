// Mechanistic regression tests: the qualitative claims the app teaches must
// hold across noise seeds. These take ~20 s.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runModel } from "../src/pipeline.js";
import { SCENARIOS, SCENARIO_ORDER } from "../src/scenarios.js";

const SEEDS = [1, 2];
const cache = new Map();
function avg(key, metric) {
  if (!cache.has(key)) {
    const runs = SEEDS.map((seed) => runModel({ ...SCENARIOS[key].params, duration: 40, seed }, null, { bands: [{ id: "alpha", min: 8, max: 13, name: "Alpha", symbol: "α" }] }).summary);
    cache.set(key, runs);
  }
  const runs = cache.get(key);
  return runs.reduce((a, r) => a + r[metric], 0) / runs.length;
}

test("every scenario has valid, complete parameters", () => {
  for (const key of SCENARIO_ORDER) assert.ok(SCENARIOS[key].params && SCENARIOS[key].label, key);
});

test("healthy reference shows a posterior-dominant alpha rhythm", () => {
  const paf = avg("healthy", "peakFrequency");
  assert.ok(paf > 9 && paf < 12, `PAF ${paf}`);
  assert.ok(avg("healthy", "rel_alpha") > 0.5);
});

test("Alzheimer-like scenario reproduces EEG slowing and reduced alpha FC", () => {
  assert.ok(avg("ad", "peakFrequency") < avg("healthy", "peakFrequency") - 1);
  assert.ok(avg("ad", "slowingRatio") > 2 * avg("healthy", "slowingRatio"));
  assert.ok(avg("ad", "fc_alpha") < 0.5 * avg("healthy", "fc_alpha"));
});

test("bvFTD-like slowing is milder than Alzheimer-like slowing", () => {
  assert.ok(avg("bvftd", "slowingRatio") > avg("healthy", "slowingRatio"));
  assert.ok(avg("bvftd", "slowingRatio") < avg("ad", "slowingRatio"));
});

test("single mechanisms: hypoexcitability slows; disintegration decouples", () => {
  assert.ok(avg("hypoexcitability", "peakFrequency") < avg("healthy", "peakFrequency") - 2);
  assert.ok(avg("disintegration", "fc_alpha") < avg("healthy", "fc_alpha"));
});
