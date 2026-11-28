// State serialisation and data import/export helpers (no DOM access).
import { PARAMS, defaultParams, sanitizeParams } from "./model/params.js";

/** Encode only parameters that differ from defaults into a URL hash. */
export function encodeState(params, extra = {}) {
  const defaults = defaultParams();
  const q = new URLSearchParams();
  for (const key of Object.keys(PARAMS)) {
    if (params[key] === undefined || params[key] === defaults[key]) continue;
    q.set(key, String(params[key]));
  }
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  return q.toString();
}

export function decodeState(hash) {
  const q = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  const raw = {};
  for (const [k, v] of q.entries()) raw[k] = v;
  return { params: sanitizeParams(raw), raw };
}

/** Split CSV/TSV text into rows of trimmed cells (handles quotes minimally). */
export function parseDelimited(text) {
  const lines = String(text).replace(/\r/g, "").split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));
  if (!lines.length) return [];
  const delim = lines[0].includes("\t") ? "\t" : lines[0].includes(";") && !lines[0].includes(",") ? ";" : ",";
  return lines.map((line) => line.split(delim).map((c) => c.trim().replace(/^"(.*)"$/, "$1")));
}

const isNumeric = (c) => c !== "" && Number.isFinite(Number(c));

/** Separate an optional header row from numeric rows. */
function splitHeader(rows) {
  if (!rows.length) return { header: null, body: [] };
  const firstNumeric = rows[0].every(isNumeric);
  return firstNumeric ? { header: null, body: rows } : { header: rows[0], body: rows.slice(1) };
}

/**
 * Parse a power spectrum: two columns (frequency, power). Extra columns are
 * averaged as additional channels/subjects.
 */
export function parsePsdCsv(text) {
  const { header, body } = splitHeader(parseDelimited(text));
  const rows = body.filter((r) => r.length >= 2 && r.every(isNumeric)).map((r) => r.map(Number));
  if (rows.length < 5) throw new Error("Expected at least 5 rows of numeric frequency,power values.");
  rows.sort((a, b) => a[0] - b[0]);
  const freqs = Float64Array.from(rows, (r) => r[0]);
  const power = Float64Array.from(rows, (r) => {
    const vals = r.slice(1);
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  });
  if (power.some((p) => p < 0)) throw new Error("Power values must be non-negative (linear units, not dB).");
  const df = freqs.length > 1 ? (freqs[freqs.length - 1] - freqs[0]) / (freqs.length - 1) : 1;
  return { freqs, power, df, label: header?.[1] ?? "Imported spectrum" };
}

/**
 * Parse multichannel time series: columns = channels/regions, rows = samples.
 * An optional first "time" column is detected (monotonic, named t/time) and
 * used to infer the sampling rate when fs is not given.
 */
export function parseTimeSeriesCsv(text, fs = null) {
  const { header, body } = splitHeader(parseDelimited(text));
  const rows = body.filter((r) => r.every(isNumeric)).map((r) => r.map(Number));
  if (rows.length < 64) throw new Error("Expected at least 64 samples (rows).");
  let names = header ? header.slice() : rows[0].map((_, i) => `ch${i + 1}`);
  let start = 0;
  const timeLike = header && /^(t|time|times|sec|seconds|ms)$/i.test(header[0]);
  let inferredFs = null;
  if (timeLike) {
    const dtRaw = (rows[rows.length - 1][0] - rows[0][0]) / (rows.length - 1);
    const scale = /ms/i.test(header[0]) ? 1000 : 1;
    inferredFs = dtRaw > 0 ? scale / dtRaw : null;
    start = 1;
    names = names.slice(1);
  }
  const rate = fs ?? inferredFs;
  if (!rate || !Number.isFinite(rate) || rate <= 0) throw new Error("Sampling rate unknown: enter it or include a time column.");
  const channels = names.map((_, c) => Float32Array.from(rows, (r) => r[c + start]));
  if (channels.length < 1) throw new Error("No channels found.");
  return { channels, names, fs: rate, seconds: rows.length / rate };
}

/**
 * Parse an n x n structural connectivity matrix. Accepts an optional header
 * row and/or first label column with region names.
 */
export function parseMatrixCsv(text) {
  let rows = parseDelimited(text);
  let header = null;
  let labels = null;
  if (rows.length && !rows[0].slice(1).every(isNumeric)) {
    header = rows[0];
    rows = rows.slice(1);
  }
  if (rows.length && rows.every((r) => !isNumeric(r[0]))) {
    labels = rows.map((r) => r[0]);
    rows = rows.map((r) => r.slice(1));
  }
  const n = rows.length;
  if (n < 3) throw new Error("Matrix must have at least 3 regions.");
  if (n > 120) throw new Error("Matrices larger than 120 regions are too slow for the browser.");
  if (!rows.every((r) => r.length === n && r.every(isNumeric))) throw new Error(`Matrix must be square and numeric (got ${n} rows).`);
  if (!labels && header) labels = header.length === n + 1 ? header.slice(1) : header;
  const matrix = rows.map((r) => Float64Array.from(r.map(Number)));
  return { matrix, labels: labels && labels.length === n ? labels : Array.from({ length: n }, (_, i) => `R${i + 1}`) };
}

/** Build CSV text from a header and rows. */
export function toCsv(header, rows) {
  const esc = (v) => {
    const s = typeof v === "number" ? (Number.isFinite(v) ? String(+v.toPrecision(7)) : "") : String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
}
