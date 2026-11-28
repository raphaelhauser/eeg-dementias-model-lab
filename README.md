# EEG Dementias Model Lab

**An in-browser whole-brain model lab for asking *which biological mechanisms produce the EEG signatures of aging, Alzheimer's disease and bvFTD*.**

![Alzheimer-like scenario in the Simulate view](docs/screenshot.png)

Dementias change the resting EEG in characteristic ways: in Alzheimer's disease the dominant rhythm slows, power shifts from alpha/beta to delta/theta and long-range alpha coupling weakens; in behavioural-variant frontotemporal dementia (bvFTD) the EEG is often less abnormal. Generative whole-brain models explain such signatures in terms of mechanisms such as **connectome disintegration**, **excitation/inhibition (E/I) imbalance** and **homeostatic inhibitory plasticity** ([Coronel-Oliveros et al., 2024](https://doi.org/10.1002/alz.13788); [Coronel-Oliveros, Moguilner et al., 2025](https://doi.org/10.1038/s44220-025-00502-7); research code: [carlosmig/EEG-Dementias](https://github.com/carlosmig/EEG-Dementias)).

This lab puts that modelling approach in a browser tab, with no install, no server and no data leaving your machine. You can:

| View | What it does |
|---|---|
| **Simulate** | Run the 24-region network and read its spectrum, regional slowing (brain map), static FC, **metaconnectivity / viscosity**, FC dynamics, source traces and homeostasis, each compared with a healthy reference and explained in plain language. |
| **Compare** | Run two conditions over several noise seeds and get a biomarker table with mean ± SD, % change and **a verdict against published EEG findings** (✓ reproduced / ✗ opposite / – negligible), plus regional and FC difference maps. |
| **Sweep** | Map any two mechanisms (e.g. SC integrity × E/I set point) onto any biomarker in parallel Web Workers; click a cell to simulate it. |
| **Fit data** | Load an empirical power spectrum or multichannel EEG/source time series (CSV) and fit mechanism parameters with a cross-entropy search. A demo "patient" with hidden parameters lets you check recoverability. |
| **Guide** | Model equations, mechanism definitions, biomarker definitions, calibration results, limits and references. |

## Quick start

```bash
python3 -m http.server 4173
```

Open <http://localhost:4173/>. Any static file server works (GitHub Pages included); a server is needed because the app uses ES modules and module Web Workers.

## The model

- **Local dynamics.** Each region has two Jansen-Rit columns sharing one pyramidal output: a slow, alpha-generating column (rate constants 120/60 s⁻¹) and a fast, gamma-generating column (660/330 s⁻¹), mixed by a slow-column weight.
- **Network.** Regions excite each other through a structural connectome scaled by global coupling *K* and driven by stochastic input. Integration is Euler–Maruyama at Δt = 0.5 ms (checked against 0.1 ms), output sampled at 250 Hz after an 8 s burn-in.
- **Inhibitory synaptic plasticity.** Feedback inhibition C4 obeys `dC4/dt = S(C3·x₀)·(r − ρ)/τ`, so pyramidal firing *r* is pulled towards the set point ρ. τ is annealed during burn-in so recordings start at equilibrium.
- **Connectome.** The default is a deterministic **synthetic 24-region scaffold** (12 regions per hemisphere with approximate MNI centroids). It is built from the exponential distance rule, homotopic callosal links and major association tracts (SLF, arcuate, uncinate, cingulum, IFOF, ILF). It is *not* patient data; load your own matrix from the sidebar for research use.

### Mechanisms

| Mechanism | Parameter(s) |
|---|---|
| Global disintegration | SC integrity (multiplies every edge) |
| Regional disintegration | pattern × severity: edge *i–j* scaled by (1 − s·vᵢ)(1 − s·vⱼ), with Alzheimer-like (temporo-parietal), bvFTD-like (fronto-insular), uniform or click-to-paint vulnerability maps |
| E/I balance | plasticity set point ρ (lower = hypoexcitable), plus a regional shift Δρ weighted by vulnerability |
| Homeostasis | plasticity on/off and time constant τ |

### Biomarkers

- **Spectrum:** peak frequency (4–14 Hz), spectral centroid, slowing ratio (δ+θ)/(α+β), θ/α ratio, relative band power and spectral entropy, all computed on Welch PSDs.
- **Functional connectivity:** band-limited amplitude-envelope correlation (default), band-signal correlation or phase-locking value, computed via an FFT band-pass and analytic signal.
- **Metaconnectivity:** correlations between sliding-window FC edge time courses, plus FCD.
- **Viscosity:** the absolute sum of negative metaconnectivity, as in Coronel-Oliveros et al. (2024), normalised by the number of edge pairs. Finite windows create chance correlations, so the lab also reports a **viscosity ratio** against a circular-shift surrogate (≈ 1 = no more coordinated than chance).

## What the calibrated scenarios show

From [`docs/calibration.md`](docs/calibration.md) (4 seeds × 60 s, regenerate with `npm run calibrate -- --write`):

| Scenario vs healthy | Peak freq. | Slowing ratio | Rel. α | Mean FC α |
|---|---|---|---|---|
| Healthy adult | 10.6 Hz | 0.09 | 78% | 0.134 |
| Alzheimer-like | **8.1 Hz** ✓ | **0.33** ✓ | **47%** ✓ | **0.013** ✓ |
| bvFTD-like | 12.0 Hz | 0.16 ✓ (milder than AD) | 52% | 0.045 |
| Hypoexcitability only | 6.9 Hz | 5.1 | 7% | 0.158 |
| Disintegration only | 12.0 Hz | 0.06 | 56% | 0.091 |

What these results show:

- **Hypoexcitability drives slowing.** Lower ρ raises homeostatic inhibition and pushes the network into theta.
- **Disintegration on its own decouples regions but speeds the rhythm**, because inhibition relaxes when network input falls.
- **Only the combination yields the Alzheimer profile:** slower rhythm, more slow-wave power, weaker alpha coupling.

The lab reports mismatches too:

- The hyperexcitable "aging" mechanism **raises** peak frequency, whereas EEG peak frequency slows with age.
- β-band viscosity barely changes in the patient scenarios (α viscosity rises towards chance instead), whereas the source study reported higher β viscosity.

## Importing data

| File | Format | Example |
|---|---|---|
| Power spectrum | column 1 = frequency (Hz), further columns = linear power (averaged) | [`examples/psd_alzheimer_like.csv`](examples/psd_alzheimer_like.csv) |
| Time series | columns = channels/sources, optional first `time` column (s), otherwise enter fs | [`examples/timeseries_healthy_8ch.csv`](examples/timeseries_healthy_8ch.csv) |
| Structural connectivity | square n × n matrix (3–120 regions), optional label row/column | [`examples/sc_default_24.csv`](examples/sc_default_24.csv) |

Imported data is processed locally. Spectra are compared as **relative** power on a log scale, so units don't matter.

## Project layout

```
index.html, styles.css      app shell and design tokens (light + dark)
src/model/                  connectome, Jansen-Rit integrator, parameter schema
src/analysis/               FFT, Welch/biomarkers, band-limited FC, metaconnectivity
src/pipeline.js             params → network → simulation → biomarkers (pure, Node-testable)
src/scenarios.js            calibrated scenarios + literature expectations
src/fit.js                  cross-entropy fitting and spectral loss
src/worker.js               module Web Worker; src/ui/workerPool.js schedules it
src/ui/charts.js            dependency-free canvas charts with tooltips
src/app.js                  UI controller
scripts/calibrate.mjs       multi-seed scenario calibration → docs/calibration.md
scripts/make-examples.mjs   regenerates examples/
tests/                      node:test suites (analysis, model, scenarios, fitting)
```

No build step and no runtime dependencies.

## Development

```bash
npm test
```

```bash
npm run calibrate -- --write
```

The test suite needs Node ≥ 18 and has no dependencies. It covers FFT/Welch correctness (Parseval), envelope recovery, FC/metaconnectivity properties, connectome structure, determinism and stability at parameter extremes, plasticity convergence, CSV parsing, fitting, and the mechanistic claims the app teaches: AD-like slowing, milder bvFTD slowing, and the single-mechanism effects.

## Limits

- **Teaching scaffold, not empirical connectivity.** The connectome is synthetic and the scenarios are hand-calibrated illustrations, not fits to patient groups.
- **Identifiability.** Many parameter combinations give similar spectra. For example, *K* and global integrity enter only as a product, so a spectrum constrains K × integrity but not each separately.
- **Simplified signals.** Signals are source-level population PSPs, with no forward model, volume conduction, aperiodic 1/f background or artefacts.
- **Not for diagnosis.** This is a research and teaching tool and must not be used clinically.

## References

- Coronel-Oliveros C, et al. Viscous dynamics associated with hypoexcitation and structural disintegration in neurodegeneration via generative whole-brain modeling. *Alzheimer's & Dementia*. 2024;20(5):3228–3250. [doi:10.1002/alz.13788](https://doi.org/10.1002/alz.13788)
- Coronel-Oliveros C, Moguilner S, et al. Diversity-sensitive brain clocks linked to biophysical mechanisms in aging and dementia. *Nature Mental Health*. 2025. [doi:10.1038/s44220-025-00502-7](https://doi.org/10.1038/s44220-025-00502-7)
- Jeong J. EEG dynamics in patients with Alzheimer's disease. *Clinical Neurophysiology*. 2004;115(7):1490–1505.
- Babiloni C, et al. What electrophysiology tells us about Alzheimer's disease. *Neurobiology of Aging*. 2020;85:58–73.
- Klimesch W. EEG alpha and theta oscillations reflect cognitive and memory performance. *Brain Research Reviews*. 1999;29:169–195.
- Lindau M, et al. Quantitative EEG abnormalities and cognitive dysfunctions in frontotemporal dementia and Alzheimer's disease. *Dementia and Geriatric Cognitive Disorders*. 2003;15(2):106–114.
