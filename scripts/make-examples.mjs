#!/usr/bin/env node
// Regenerate the example files in examples/ (used to try the import paths).
import { writeFileSync } from "node:fs";
import { runModel } from "../src/pipeline.js";
import { SCENARIOS } from "../src/scenarios.js";
import { REGIONS, buildDefaultConnectome } from "../src/model/connectome.js";
import { toCsv } from "../src/io.js";

const out = (name, text) => writeFileSync(new URL(`../examples/${name}`, import.meta.url), `${text}\n`);

// 1. Power spectrum of an Alzheimer-like run (frequency, power).
const ad = runModel({ ...SCENARIOS.ad.params, duration: 60, seed: 42 }, null, { skipMc: true });
out("psd_alzheimer_like.csv", toCsv(["frequency_hz", "power"], Array.from(ad.analysis.psd.freqs, (f, k) => [f, ad.analysis.psd.power[k]])));

// 2. Short multichannel time series (8 posterior/temporal sources, 20 s, 250 Hz).
const healthy = runModel({ ...SCENARIOS.healthy.params, duration: 20, seed: 42 }, null, { skipMc: true });
const pick = ["L PCC", "R PCC", "L IPL", "R IPL", "L OCC", "R OCC", "L LTC", "R LTC"].map((l) => REGIONS.findIndex((r) => r.label === l));
const eeg = healthy.sim.eeg;
out("timeseries_healthy_8ch.csv", toCsv(["time", ...pick.map((i) => REGIONS[i].label.replace(" ", "_"))], Array.from({ length: eeg[0].length }, (_, t) => [+(t / healthy.sim.fs).toFixed(4), ...pick.map((i) => +eeg[i][t].toFixed(4))])));

// 3. Structural connectivity matrix with labels (the default 24-region scaffold).
const sc = buildDefaultConnectome();
const labels = REGIONS.map((r) => r.label.replace(" ", "_"));
out("sc_default_24.csv", toCsv(["", ...labels], sc.map((row, i) => [labels[i], ...Array.from(row, (v) => +v.toFixed(4))])));
console.log("wrote examples/");
