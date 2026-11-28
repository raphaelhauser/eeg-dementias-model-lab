import { test } from "node:test";
import assert from "node:assert/strict";
import { fft } from "../src/analysis/fft.js";
import { welch, bandPowers, peakFrequency, spectralBiomarkers, interpolatePsd } from "../src/analysis/spectral.js";
import { analyticBand, staticFc, metaconnectivity, measureSeries, bandAnalytic } from "../src/analysis/connectivity.js";
import { normalGenerator } from "../src/model/jansenRit.js";

const fs = 250;
const sine = (f, seconds, phase = 0, amp = 1) => Float64Array.from({ length: seconds * fs }, (_, i) => amp * Math.sin(2 * Math.PI * f * (i / fs) + phase));
const noise = (seconds, seed, scale = 1) => {
  const g = normalGenerator(seed);
  return Float64Array.from({ length: seconds * fs }, () => scale * g());
};

test("FFT round-trips and finds a pure tone", () => {
  const n = 256;
  const re = Float64Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * 8 * i) / n));
  const im = new Float64Array(n);
  const orig = re.slice();
  fft(re, im);
  let best = 0;
  for (let k = 1; k < n / 2; k += 1) if (Math.hypot(re[k], im[k]) > Math.hypot(re[best], im[best])) best = k;
  assert.equal(best, 8);
  fft(re, im, true);
  for (let i = 0; i < n; i += 1) assert.ok(Math.abs(re[i] / n - orig[i]) < 1e-9);
});

test("FFT rejects non power-of-two lengths", () => {
  assert.throws(() => fft(new Float64Array(10), new Float64Array(10)));
});

test("Welch PSD peak and band powers for a 10 Hz rhythm", () => {
  const x = sine(10.25, 30).map((v, i) => v + 0.3 * noise(30, 3)[i]);
  const psd = welch(x, fs);
  assert.ok(Math.abs(peakFrequency(psd) - 10.25) < 0.15, `peak ${peakFrequency(psd)}`);
  const bands = bandPowers(psd);
  const total = bands.reduce((a, b) => a + b.relative, 0);
  assert.ok(Math.abs(total - 1) < 0.02, `relative powers sum to ${total}`);
  assert.equal(bands.reduce((a, b) => (b.relative > a.relative ? b : a)).id, "alpha");
});

test("Welch PSD integrates to signal variance (Parseval)", () => {
  const x = noise(60, 11);
  const psd = welch(x, fs, { fmin: 0, fmax: fs / 2 });
  let area = 0;
  for (const p of psd.power) area += p * psd.df;
  assert.ok(Math.abs(area - 1) < 0.1, `area ${area}`);
});

test("slowing biomarkers rise when power moves from alpha to theta", () => {
  const fast = welch(sine(10, 30).map((v, i) => v + 0.2 * noise(30, 1)[i]), fs);
  const slow = welch(sine(6, 30).map((v, i) => v + 0.2 * noise(30, 1)[i]), fs);
  const a = spectralBiomarkers(fast);
  const b = spectralBiomarkers(slow);
  assert.ok(b.peakFrequency < a.peakFrequency);
  assert.ok(b.slowingRatio > a.slowingRatio * 10);
  assert.ok(b.thetaAlphaRatio > a.thetaAlphaRatio);
});

test("PSD interpolation preserves values on matching grids", () => {
  const psd = welch(noise(20, 5), fs);
  const same = interpolatePsd(psd, psd.freqs);
  for (let k = 0; k < psd.freqs.length; k += 1) assert.ok(Math.abs(same.power[k] - psd.power[k]) < 1e-12);
});

test("analytic band-pass recovers the envelope of an AM signal", () => {
  const seconds = 20;
  const carrier = sine(10, seconds);
  const env = Float64Array.from({ length: seconds * fs }, (_, i) => 1 + 0.5 * Math.sin(2 * Math.PI * 0.25 * (i / fs)));
  const x = carrier.map((v, i) => v * env[i] + 0.5 * Math.sin(2 * Math.PI * 30 * (i / fs)));
  const { re, im } = analyticBand(x, fs, 8, 13);
  let err = 0;
  const lo = fs * 2;
  const hi = x.length - fs * 2;
  for (let i = lo; i < hi; i += 1) err += Math.abs(Math.hypot(re[i], im[i]) - env[i]);
  assert.ok(err / (hi - lo) < 0.05, `mean envelope error ${err / (hi - lo)}`);
});

test("static FC: identical signals = 1, independent noise ≈ 0, PLV of phase-locked tones = 1", () => {
  const shared = noise(30, 2);
  const signals = [shared, shared.slice(), noise(30, 99)];
  for (const measure of ["aec", "corr"]) {
    const series = measureSeries(bandAnalytic(signals, fs, { min: 8, max: 13 }), measure);
    const fc = staticFc(series, measure);
    assert.ok(fc[0][1] > 0.999, `${measure} identical ${fc[0][1]}`);
    assert.ok(Math.abs(fc[0][2]) < 0.15, `${measure} independent ${fc[0][2]}`);
    assert.equal(fc[1][0], fc[0][1]);
  }
  const locked = [sine(10, 20), sine(10, 20, 1.2)];
  const plv = staticFc(measureSeries(bandAnalytic(locked, fs, { min: 8, max: 13 }), "plv"), "plv");
  assert.ok(plv[0][1] > 0.99);
});

test("metaconnectivity: symmetric, bounded, viscosity non-negative with surrogate floor", () => {
  const signals = Array.from({ length: 6 }, (_, i) => noise(40, 20 + i));
  const series = measureSeries(bandAnalytic(signals, fs, { min: 8, max: 13 }), "aec");
  const mc = metaconnectivity(series, fs, "aec", { windowSec: 2, stepSec: 0.5 });
  assert.equal(mc.edges, 15);
  assert.ok(mc.windows > 70);
  for (let a = 0; a < mc.edges; a += 1) {
    assert.ok(Math.abs(mc.mc[a][a] - 1) < 1e-6);
    for (let b = 0; b < mc.edges; b += 1) {
      assert.ok(Math.abs(mc.mc[a][b] - mc.mc[b][a]) < 1e-6);
      assert.ok(mc.mc[a][b] <= 1.0001 && mc.mc[a][b] >= -1.0001);
    }
  }
  assert.ok(mc.viscosity >= 0 && mc.nullViscosity > 0);
  // Independent regions: observed viscosity should be close to chance.
  assert.ok(mc.viscosityRatio > 0.6 && mc.viscosityRatio < 1.5, `ratio ${mc.viscosityRatio}`);
  assert.equal(mc.fcd.length, mc.windows);
});

test("metaconnectivity: shared slow modulation makes edges co-fluctuate (ratio < 1)", () => {
  const seconds = 60;
  const drive = Float64Array.from({ length: seconds * fs }, (_, i) => 1 + 0.9 * Math.sin(2 * Math.PI * 0.05 * (i / fs)));
  const common = noise(seconds, 400);
  const signals = Array.from({ length: 6 }, (_, k) => {
    const own = noise(seconds, 500 + k);
    return own.map((v, i) => v + 1.5 * drive[i] * common[i]);
  });
  const series = measureSeries(bandAnalytic(signals, fs, { min: 8, max: 13 }), "corr");
  const mc = metaconnectivity(series, fs, "corr", { windowSec: 2, stepSec: 0.5 });
  assert.ok(mc.viscosityRatio < 0.7, `ratio ${mc.viscosityRatio}`);
});
