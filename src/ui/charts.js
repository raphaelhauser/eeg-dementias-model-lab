// Dependency-free canvas charts with HiDPI rendering, theme tokens from CSS
// custom properties and HTML hover tooltips.

export function token(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function theme() {
  return {
    surface: token("--surface-1"),
    ink: token("--text-primary"),
    muted: token("--text-secondary"),
    grid: token("--grid"),
    axis: token("--axis"),
    s1: token("--series-1"),
    s2: token("--series-2"),
    s3: token("--series-3"),
    mid: token("--diverging-mid"),
    font: `12px ${token("--font-ui") || "system-ui, sans-serif"}`,
  };
}

export function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(10, rect.width);
  const height = Math.max(10, rect.height);
  const w = Math.round(width * dpr);
  const h = Math.round(height * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

// ---------------------------------------------------------------- colours
function hexToRgb(hex) {
  const h = hex.replace("#", "");
  const v = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}
function mix(a, b, t) {
  return [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t));
}
const SEQ = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"].map(hexToRgb);
const RED = ["#fde0dc", "#f7b4ab", "#f18476", "#ec4647", "#c93233", "#a12122", "#781516"].map(hexToRgb);

function ramp(stops, t) {
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  return mix(stops[i], stops[i + 1], x - i);
}

/** Sequential blue, t in [0,1]. Returns [r,g,b]. */
export function sequential(t) {
  return ramp(SEQ, t);
}

/** Diverging blue (negative) - gray - red (positive), t in [-1, 1]. */
export function diverging(t, midHex) {
  const mid = hexToRgb(midHex || "#efefef");
  const c = Math.max(-1, Math.min(1, t));
  if (c >= 0) return c < 0.15 ? mix(mid, RED[0], c / 0.15) : ramp(RED, (c - 0.15) / 0.85);
  const a = -c;
  return a < 0.15 ? mix(mid, SEQ[0], a / 0.15) : ramp(SEQ, (a - 0.15) / 0.85);
}

export const rgb = (c, alpha = 1) => (alpha === 1 ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${alpha})`);

// ---------------------------------------------------------------- tooltip
let tooltipEl = null;
function tooltip() {
  if (!tooltipEl) {
    tooltipEl = document.createElement("div");
    tooltipEl.className = "chart-tooltip";
    tooltipEl.setAttribute("role", "tooltip");
    document.body.appendChild(tooltipEl);
  }
  return tooltipEl;
}
export function showTooltip(html, clientX, clientY) {
  const el = tooltip();
  el.innerHTML = html;
  el.style.display = "block";
  const pad = 14;
  const { innerWidth: W, innerHeight: H } = window;
  const r = el.getBoundingClientRect();
  let x = clientX + pad;
  let y = clientY + pad;
  if (x + r.width > W - 8) x = clientX - r.width - pad;
  if (y + r.height > H - 8) y = clientY - r.height - pad;
  el.style.left = `${Math.max(8, x)}px`;
  el.style.top = `${Math.max(8, y)}px`;
}
export function hideTooltip() {
  if (tooltipEl) tooltipEl.style.display = "none";
}

/**
 * Attach hover/click handlers. `hit(x, y)` returns null or
 * { html, redraw?: fn } in CSS pixel coordinates of the canvas.
 */
export function interact(canvas, { hit, click, leave }) {
  canvas._hit = hit;
  canvas._click = click;
  canvas._leave = leave;
  if (canvas._wired) return;
  canvas._wired = true;
  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  canvas.addEventListener("pointermove", (e) => {
    const res = canvas._hit?.(...pos(e));
    if (res?.html) showTooltip(res.html, e.clientX, e.clientY);
    else hideTooltip();
    canvas.style.cursor = res?.cursor ?? (canvas._click && res ? "pointer" : "default");
  });
  canvas.addEventListener("pointerleave", () => {
    hideTooltip();
    canvas._leave?.();
  });
  canvas.addEventListener("click", (e) => canvas._click?.(...pos(e)));
}

// ---------------------------------------------------------------- axes
function niceStep(span, target = 5) {
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  return (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
}
export function linearTicks(min, max, target = 5) {
  const step = niceStep(max - min || 1, target);
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) ticks.push(+v.toFixed(10));
  return ticks;
}
function fmtTick(v) {
  const a = Math.abs(v);
  if (a === 0) return "0";
  if (a >= 1000) return `${(v / 1000).toFixed(a >= 10000 ? 0 : 1)}K`;
  if (a < 0.01) return v.toExponential(0);
  return String(+v.toPrecision(3));
}

function drawFrame(ctx, t, box, { xTicks, yTicks, xMap, yMap, xLabel, yLabel, yFormat = fmtTick, xFormat = fmtTick }) {
  ctx.font = t.font;
  ctx.lineWidth = 1;
  ctx.strokeStyle = t.grid;
  ctx.fillStyle = t.muted;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const v of yTicks) {
    const y = Math.round(yMap(v)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(box.l, y);
    ctx.lineTo(box.r, y);
    ctx.stroke();
    ctx.fillText(yFormat(v), box.l - 6, y);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const v of xTicks) ctx.fillText(xFormat(v), xMap(v), box.b + 6);
  ctx.strokeStyle = t.axis;
  ctx.beginPath();
  ctx.moveTo(box.l, Math.round(box.b) + 0.5);
  ctx.lineTo(box.r, Math.round(box.b) + 0.5);
  ctx.stroke();
  if (xLabel) {
    ctx.textBaseline = "bottom";
    ctx.fillText(xLabel, (box.l + box.r) / 2, box.h - 2);
  }
  if (yLabel) {
    ctx.save();
    ctx.translate(12, (box.t + box.b) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textBaseline = "middle";
    ctx.fillText(yLabel, 0, 0);
    ctx.restore();
  }
}

/**
 * Line chart with optional log-y, shaded bands, crosshair tooltip.
 * series: [{ name, color, x: number[], y: number[], dash?, width? }]
 */
export function lineChart(canvas, cfg) {
  const t = theme();
  const draw = (hoverX = null) => {
    const { ctx, width, height } = setupCanvas(canvas);
    const box = { l: 56, r: width - 14, t: 12, b: height - 40, h: height };
    const series = cfg.series.filter((s) => s && s.x.length);
    const xMin = cfg.xRange?.[0] ?? Math.min(...series.map((s) => s.x[0]));
    const xMax = cfg.xRange?.[1] ?? Math.max(...series.map((s) => s.x[s.x.length - 1]));
    const tf = cfg.logY ? (v) => Math.log10(Math.max(v, 1e-30)) : (v) => v;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const s of series) {
      for (let i = 0; i < s.x.length; i += 1) {
        if (s.x[i] < xMin || s.x[i] > xMax) continue;
        const v = tf(s.y[i]);
        if (Number.isFinite(v)) {
          yMin = Math.min(yMin, v);
          yMax = Math.max(yMax, v);
        }
      }
    }
    if (cfg.yRange) [yMin, yMax] = cfg.yRange.map(tf);
    if (!Number.isFinite(yMin)) [yMin, yMax] = [0, 1];
    if (yMax - yMin < 1e-12) yMax = yMin + 1;
    const padY = (yMax - yMin) * 0.06;
    yMin -= cfg.logY || cfg.yZero === false ? padY : 0;
    if (!cfg.logY && cfg.yZero !== false) yMin = Math.min(0, yMin);
    yMax += padY;
    const xMap = (v) => box.l + ((v - xMin) / (xMax - xMin)) * (box.r - box.l);
    const yMap = (v) => box.b - ((v - yMin) / (yMax - yMin)) * (box.b - box.t);

    if (cfg.bands) {
      ctx.font = t.font;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      cfg.bands.forEach((b, i) => {
        const x0 = xMap(Math.max(xMin, b.min));
        const x1 = xMap(Math.min(xMax, b.max));
        if (i % 2 === 0) {
          ctx.fillStyle = t.grid;
          ctx.globalAlpha = 0.45;
          ctx.fillRect(x0, box.t, x1 - x0, box.b - box.t);
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = t.muted;
        if (ctx.measureText(b.symbol).width < x1 - x0 - 4) ctx.fillText(b.symbol, (x0 + x1) / 2, box.t + 2);
      });
    }

    const yTicks = cfg.logY ? linearTicks(yMin, yMax, 4).filter((v) => Number.isInteger(v)) : linearTicks(yMin, yMax, 5);
    drawFrame(ctx, t, box, {
      xTicks: cfg.integerX ? linearTicks(xMin, xMax, 8).filter(Number.isInteger) : linearTicks(xMin, xMax, 8),
      yTicks,
      xMap,
      yMap,
      xLabel: cfg.xLabel,
      yLabel: cfg.yLabel,
      yFormat: cfg.logY ? (v) => `10${superscript(v)}` : cfg.yFormat,
    });

    ctx.save();
    ctx.beginPath();
    ctx.rect(box.l, box.t - 2, box.r - box.l, box.b - box.t + 4);
    ctx.clip();
    for (const s of series) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width ?? 2;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.setLineDash(s.dash ?? []);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < s.x.length; i += 1) {
        const v = tf(s.y[i]);
        if (!Number.isFinite(v)) continue;
        const x = xMap(s.x[i]);
        const y = yMap(v);
        if (!started) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        started = true;
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    if (cfg.markers) {
      for (const m of cfg.markers) {
        const x = xMap(m.x);
        ctx.strokeStyle = m.color;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x, box.t);
        ctx.lineTo(x, box.b);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    if (cfg.hLines) {
      for (const h of cfg.hLines) {
        const y = yMap(tf(h.y));
        ctx.strokeStyle = h.color ?? t.muted;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(box.l, y);
        ctx.lineTo(box.r, y);
        ctx.stroke();
        ctx.setLineDash([]);
        if (h.label) {
          ctx.fillStyle = t.muted;
          ctx.textAlign = "right";
          ctx.textBaseline = "bottom";
          ctx.fillText(h.label, box.r - 4, y - 3);
        }
      }
    }
    ctx.restore();

    if (hoverX !== null) {
      const x = xMap(hoverX);
      ctx.strokeStyle = t.axis;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, box.t);
      ctx.lineTo(x, box.b);
      ctx.stroke();
      for (const s of series) {
        const i = nearestIndex(s.x, hoverX);
        const v = tf(s.y[i]);
        if (!Number.isFinite(v)) continue;
        ctx.fillStyle = s.color;
        ctx.strokeStyle = t.surface;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(xMap(s.x[i]), yMap(v), 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    return { box, xMap, xMin, xMax, series };
  };

  const state = draw();
  interact(canvas, {
    hit: (x, y) => {
      const { box, xMin, xMax, series } = state;
      if (x < box.l || x > box.r || y < box.t || y > box.b) {
        draw();
        return null;
      }
      const xv = xMin + ((x - box.l) / (box.r - box.l)) * (xMax - xMin);
      const snapped = series[0].x[nearestIndex(series[0].x, xv)];
      draw(snapped);
      const rows = series.map((s) => {
        const i = nearestIndex(s.x, snapped);
        return `<div class="tt-row"><span class="tt-key" style="background:${s.color}"></span>${s.name}<b>${(cfg.valueFormat ?? fmtSci)(s.y[i])}</b></div>`;
      });
      return { html: `<div class="tt-title">${(cfg.xFormat ?? ((v) => `${v.toFixed(2)} ${cfg.xUnit ?? ""}`))(snapped)}</div>${rows.join("")}` };
    },
    leave: () => draw(),
  });
}

function superscript(n) {
  const map = { "-": "⁻", 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹" };
  return String(n).split("").map((c) => map[c] ?? c).join("");
}
function fmtSci(v) {
  if (!Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  return a !== 0 && (a < 0.01 || a >= 1e4) ? v.toExponential(2) : v.toFixed(3);
}
function nearestIndex(xs, x) {
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < x) lo = mid;
    else hi = mid;
  }
  return Math.abs(xs[lo] - x) <= Math.abs(xs[hi] - x) ? lo : hi;
}

/**
 * Grouped columns. groups: [{ label, values: number[] }], series: [{ name, color }]
 */
export function groupedBars(canvas, cfg) {
  const t = theme();
  const draw = (hover = null) => {
    const { ctx, width, height } = setupCanvas(canvas);
    const box = { l: 48, r: width - 10, t: 14, b: height - 30, h: height };
    const max = cfg.max ?? Math.max(1e-9, ...cfg.groups.flatMap((g) => g.values.filter(Number.isFinite)));
    const yMap = (v) => box.b - (v / max) * (box.b - box.t);
    const slot = (box.r - box.l) / cfg.groups.length;
    const ns = cfg.series.length;
    const barW = Math.min(24, (slot * 0.7 - (ns - 1) * 2) / ns);
    const groupW = ns * barW + (ns - 1) * 2;
    drawFrame(ctx, t, box, { xTicks: [], yTicks: linearTicks(0, max, 4), xMap: () => 0, yMap, yFormat: cfg.yFormat });
    const rects = [];
    cfg.groups.forEach((g, gi) => {
      const x0 = box.l + gi * slot + (slot - groupW) / 2;
      g.values.forEach((v, si) => {
        if (!Number.isFinite(v)) return;
        const x = x0 + si * (barW + 2);
        const y = yMap(v);
        const h = box.b - y;
        ctx.fillStyle = cfg.series[si].color;
        ctx.globalAlpha = hover && (hover.gi !== gi || hover.si !== si) ? 0.55 : 1;
        roundTop(ctx, x, y, barW, h, Math.min(4, h));
        ctx.globalAlpha = 1;
        rects.push({ x, y, w: barW, h, gi, si, v });
      });
      ctx.fillStyle = t.ink;
      ctx.font = t.font;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText(g.label, box.l + gi * slot + slot / 2, box.b + 8);
    });
    return rects;
  };
  let rects = draw();
  interact(canvas, {
    hit: (x, y) => {
      const r = rects.find((q) => x >= q.x - 3 && x <= q.x + q.w + 3 && y >= Math.min(q.y, q.y + q.h - 12) - 4 && y <= q.y + q.h);
      rects = draw(r ? { gi: r.gi, si: r.si } : null);
      if (!r) return null;
      const g = cfg.groups[r.gi];
      return { html: `<div class="tt-title">${g.tooltipLabel ?? g.label}</div>${cfg.series.map((s, i) => `<div class="tt-row"><span class="tt-key" style="background:${s.color}"></span>${s.name}<b>${(cfg.valueFormat ?? fmtTick)(g.values[i])}</b></div>`).join("")}` };
    },
    leave: () => {
      rects = draw();
    },
  });
}

function roundTop(ctx, x, y, w, h, r) {
  if (h <= 0) return;
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
  ctx.fill();
}

/**
 * Square heatmap of a matrix (rows x cols). Large matrices are drawn through
 * an offscreen ImageData for speed.
 * cfg: { matrix, min, max, diverging, labels?, rowLabels?, colLabels?, title, format, onClick, legend }
 */
export function heatmap(canvas, cfg) {
  const t = theme();
  const rows = cfg.matrix.length;
  const cols = cfg.matrix[0]?.length ?? 0;
  const color = (v) => {
    if (!Number.isFinite(v)) return [128, 128, 128];
    if (cfg.diverging) return diverging(v / Math.max(Math.abs(cfg.min), Math.abs(cfg.max)), t.mid);
    return sequential((v - cfg.min) / Math.max(1e-12, cfg.max - cfg.min));
  };
  const draw = (hover = null) => {
    const { ctx, width, height } = setupCanvas(canvas);
    const legendH = 30;
    const rowLabels = cfg.rowLabels ?? cfg.labels;
    const colLabels = cfg.colLabels ?? cfg.labels;
    const titlePad = cfg.xTitle || cfg.yTitle ? 18 : 0;
    const labelPad = (rowLabels && rows <= 40 ? 44 : 8) + titlePad;
    const size = Math.max(10, Math.min(width - labelPad - 8, height - labelPad - legendH - 4));
    const x0 = labelPad + Math.max(0, (width - labelPad - 8 - size) / 2);
    const y0 = labelPad;
    const cw = size / cols;
    const ch = size / rows;
    if (rows * cols > 4000) {
      const img = ctx.createImageData(cols, rows);
      for (let i = 0; i < rows; i += 1) {
        for (let j = 0; j < cols; j += 1) {
          const c = color(cfg.matrix[i][j]);
          const k = (i * cols + j) * 4;
          img.data[k] = c[0];
          img.data[k + 1] = c[1];
          img.data[k + 2] = c[2];
          img.data[k + 3] = 255;
        }
      }
      const off = document.createElement("canvas");
      off.width = cols;
      off.height = rows;
      off.getContext("2d").putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, x0, y0, size, size);
    } else {
      for (let i = 0; i < rows; i += 1) {
        for (let j = 0; j < cols; j += 1) {
          ctx.fillStyle = rgb(color(cfg.matrix[i][j]));
          ctx.fillRect(x0 + j * cw, y0 + i * ch, Math.ceil(cw), Math.ceil(ch));
        }
      }
    }
    if (cfg.dividers) {
      ctx.strokeStyle = t.surface;
      ctx.lineWidth = 1.5;
      for (const d of cfg.dividers) {
        ctx.beginPath();
        ctx.moveTo(x0 + d * cw, y0);
        ctx.lineTo(x0 + d * cw, y0 + size);
        ctx.moveTo(x0, y0 + d * ch);
        ctx.lineTo(x0 + size, y0 + d * ch);
        ctx.stroke();
      }
    }
    if (hover) {
      ctx.strokeStyle = t.ink;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x0 + hover.j * cw, y0 + hover.i * ch, cw, ch);
    }
    if (rowLabels && rows <= 40) {
      ctx.font = `10px ${token("--font-ui")}`;
      ctx.fillStyle = t.muted;
      ctx.textBaseline = "middle";
      ctx.textAlign = "right";
      const every = rows > 24 ? 2 : 1;
      for (let i = 0; i < rows; i += every) ctx.fillText(rowLabels[i], x0 - 4, y0 + (i + 0.5) * ch);
      for (let j = 0; j < cols; j += every) {
        ctx.save();
        ctx.translate(x0 + (j + 0.5) * cw, y0 - 4);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = "left";
        ctx.fillText(colLabels[j], 0, 0);
        ctx.restore();
      }
    }
    if (cfg.xTitle || cfg.yTitle) {
      ctx.font = t.font;
      ctx.fillStyle = t.ink;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      if (cfg.xTitle) ctx.fillText(cfg.xTitle, x0 + size / 2, 2);
      if (cfg.yTitle) {
        ctx.save();
        ctx.translate(x0 - labelPad + 4, y0 + size / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(cfg.yTitle, 0, 0);
        ctx.restore();
      }
    }
    // Colour legend
    const ly = y0 + size + 12;
    const lw = Math.min(size, 220);
    const lx = x0 + (size - lw) / 2;
    for (let k = 0; k < lw; k += 1) {
      const v = cfg.min + (k / (lw - 1)) * (cfg.max - cfg.min);
      ctx.fillStyle = rgb(color(v));
      ctx.fillRect(lx + k, ly, 1.5, 8);
    }
    ctx.font = t.font;
    ctx.fillStyle = t.muted;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    ctx.fillText(fmtTick(cfg.min), lx, ly + 10);
    ctx.textAlign = "right";
    ctx.fillText(fmtTick(cfg.max), lx + lw, ly + 10);
    if (cfg.legend) {
      ctx.textAlign = "center";
      ctx.fillText(cfg.legend, lx + lw / 2, ly + 10);
    }
    return { x0, y0, cw, ch, size };
  };
  let geo = draw();
  const cellAt = (x, y) => {
    const j = Math.floor((x - geo.x0) / geo.cw);
    const i = Math.floor((y - geo.y0) / geo.ch);
    return i >= 0 && j >= 0 && i < rows && j < cols ? { i, j } : null;
  };
  interact(canvas, {
    hit: (x, y) => {
      const c = cellAt(x, y);
      geo = draw(c);
      if (!c) return null;
      return { html: cfg.tooltip ? cfg.tooltip(c.i, c.j, cfg.matrix[c.i][c.j]) : `${c.i}, ${c.j}: <b>${fmtSci(cfg.matrix[c.i][c.j])}</b>`, cursor: cfg.onClick ? "pointer" : "crosshair" };
    },
    click: cfg.onClick
      ? (x, y) => {
          const c = cellAt(x, y);
          if (c) cfg.onClick(c.i, c.j);
        }
      : null,
    leave: () => {
      geo = draw();
    },
  });
}

/**
 * Axial "glass brain" map of regions.
 * cfg: { regions, positions, values, min, max, diverging, W, vulnerability, selected, format, onClick, legend }
 */
export function brainMap(canvas, cfg) {
  const t = theme();
  const draw = (hover = -1) => {
    const { ctx, width, height } = setupCanvas(canvas);
    const legendH = 30;
    const h = height - legendH;
    const s = Math.min(width / 1.0, h / 1.1) * 0.92;
    const ox = (width - s) / 2;
    const oy = (h - s * 1.1) / 2 + 4;
    const P = cfg.positions.map((p) => ({ x: ox + p.x * s, y: oy + p.y * s * 1.1 }));
    if (cfg.outline !== false) {
      ctx.strokeStyle = t.axis;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(ox + s / 2, oy + s * 0.55, s * 0.44, s * 0.53, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(ox + s / 2, oy + s * 0.04);
      ctx.lineTo(ox + s / 2, oy + s * 1.06);
      ctx.setLineDash([2, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = t.muted;
      ctx.font = t.font;
      ctx.textAlign = "center";
      ctx.fillText("L", ox + s * 0.1, oy + s * 0.08);
      ctx.fillText("R", ox + s * 0.9, oy + s * 0.08);
      ctx.fillText("anterior", ox + s / 2, oy - 2 + s * 0.0);
    }
    if (cfg.W) {
      const n = cfg.W.length;
      for (let i = 0; i < n; i += 1) {
        for (let j = i + 1; j < n; j += 1) {
          const w = cfg.W[i][j];
          if (w <= 0.02) continue;
          ctx.strokeStyle = t.muted;
          ctx.globalAlpha = Math.min(0.55, 0.06 + w * 0.5) * (hover >= 0 && hover !== i && hover !== j ? 0.25 : 1);
          ctx.lineWidth = 0.5 + w * 2;
          ctx.beginPath();
          ctx.moveTo(P[i].x, P[i].y);
          ctx.lineTo(P[j].x, P[j].y);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }
    const r = Math.max(7, Math.min(13, s / 32));
    cfg.regions.forEach((reg, i) => {
      const v = cfg.values?.[i];
      const c = cfg.diverging
        ? diverging(v / Math.max(Math.abs(cfg.min), Math.abs(cfg.max), 1e-12), t.mid)
        : sequential((v - cfg.min) / Math.max(1e-12, cfg.max - cfg.min));
      const vul = cfg.vulnerability?.[i] ?? 0;
      if (vul > 0) {
        ctx.strokeStyle = t.s2;
        ctx.globalAlpha = 0.35 + 0.65 * vul;
        ctx.lineWidth = 1 + vul * 2;
        ctx.beginPath();
        ctx.arc(P[i].x, P[i].y, r + 3.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = Number.isFinite(v) ? rgb(c) : t.grid;
      ctx.strokeStyle = t.surface;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(P[i].x, P[i].y, i === hover || i === cfg.selected ? r + 2 : r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (i === cfg.selected) {
        ctx.strokeStyle = t.ink;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    });
    if (cfg.labels !== false && cfg.regions.length <= 30) {
      ctx.font = `10px ${token("--font-ui")}`;
      ctx.fillStyle = t.muted;
      const bilateral = cfg.regions.every((reg) => reg.hemi);
      cfg.regions.forEach((reg, i) => {
        if (bilateral) {
          // Atlas is symmetric: label the left hemisphere only, beside the node.
          if (reg.hemi !== "L") return;
          ctx.textAlign = "right";
          ctx.textBaseline = "middle";
          ctx.fillText(reg.key, P[i].x - r - 6, P[i].y);
        } else {
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillText(reg.key ?? reg.label, P[i].x, P[i].y + r + 3);
        }
      });
    }
    // legend
    const lw = Math.min(220, width * 0.6);
    const lx = (width - lw) / 2;
    const ly = height - legendH + 6;
    for (let k = 0; k < lw; k += 1) {
      const v = cfg.min + (k / (lw - 1)) * (cfg.max - cfg.min);
      const c = cfg.diverging ? diverging(v / Math.max(Math.abs(cfg.min), Math.abs(cfg.max), 1e-12), t.mid) : sequential(k / (lw - 1));
      ctx.fillStyle = rgb(c);
      ctx.fillRect(lx + k, ly, 1.5, 8);
    }
    ctx.font = t.font;
    ctx.fillStyle = t.muted;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    ctx.fillText(cfg.format(cfg.min), lx, ly + 10);
    ctx.textAlign = "right";
    ctx.fillText(cfg.format(cfg.max), lx + lw, ly + 10);
    if (cfg.legend) {
      ctx.textAlign = "center";
      ctx.fillText(cfg.legend, lx + lw / 2, ly + 10);
    }
    return { P, r };
  };
  let geo = draw();
  const nodeAt = (x, y) => geo.P.findIndex((p) => Math.hypot(p.x - x, p.y - y) <= geo.r + 5);
  interact(canvas, {
    hit: (x, y) => {
      const i = nodeAt(x, y);
      geo = draw(i);
      if (i < 0) return null;
      return { html: cfg.tooltip(i), cursor: cfg.onClick ? "pointer" : "default" };
    },
    click: cfg.onClick
      ? (x, y) => {
          const i = nodeAt(x, y);
          if (i >= 0) cfg.onClick(i);
        }
      : null,
    leave: () => {
      geo = draw();
    },
  });
}

/** Stacked EEG traces (one row per channel), like a clinical EEG viewer. */
export function eegTraces(canvas, cfg) {
  const t = theme();
  const { ctx, width, height } = setupCanvas(canvas);
  const labelW = 56;
  const box = { l: labelW, r: width - 8, t: 6, b: height - 24 };
  const n = cfg.channels.length;
  const rowH = (box.b - box.t) / n;
  const start = Math.round(cfg.start * cfg.fs);
  const len = Math.min(Math.round(cfg.seconds * cfg.fs), cfg.channels[0].length - start);
  // Common robust scale across channels so amplitudes are comparable.
  let sd = 0;
  let count = 0;
  for (const ch of cfg.channels) {
    let m = 0;
    for (let i = start; i < start + len; i += 1) m += ch[i];
    m /= len;
    for (let i = start; i < start + len; i += 4) {
      sd += (ch[i] - m) ** 2;
      count += 1;
    }
  }
  sd = Math.sqrt(sd / Math.max(1, count)) || 1;
  const gain = (rowH * 0.32) / sd;
  ctx.font = `10px ${token("--font-ui")}`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  const step = Math.max(1, Math.floor(len / (box.r - box.l) / 2));
  cfg.channels.forEach((ch, c) => {
    const yc = box.t + (c + 0.5) * rowH;
    let m = 0;
    for (let i = start; i < start + len; i += 1) m += ch[i];
    m /= len;
    ctx.fillStyle = c === cfg.highlight ? t.ink : t.muted;
    ctx.fillText(cfg.labels[c], box.l - 6, yc);
    ctx.strokeStyle = c === cfg.highlight ? t.s1 : cfg.vulnerability?.[c] > 0.5 ? t.s2 : t.ink;
    ctx.globalAlpha = c === cfg.highlight ? 1 : 0.8;
    ctx.lineWidth = c === cfg.highlight ? 1.4 : 0.8;
    ctx.beginPath();
    for (let i = 0; i < len; i += step) {
      const x = box.l + (i / (len - 1)) * (box.r - box.l);
      const y = yc - (ch[start + i] - m) * gain;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  });
  ctx.fillStyle = t.muted;
  ctx.font = t.font;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const s of linearTicks(cfg.start, cfg.start + cfg.seconds, 6)) {
    const x = box.l + ((s - cfg.start) / cfg.seconds) * (box.r - box.l);
    ctx.fillText(`${s}s`, x, box.b + 6);
  }
}
