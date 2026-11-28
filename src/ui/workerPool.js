// Small pool of module workers with a FIFO queue and cancellation.
// Falls back to running tasks on the main thread if workers are unavailable
// (for example when the page is opened from file://).

export class WorkerPool {
  constructor(size = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1))) {
    this.size = size;
    this.workers = [];
    this.queue = [];
    this.nextId = 1;
    this.fallback = null;
    try {
      for (let i = 0; i < size; i += 1) this.workers.push(this.#spawn());
    } catch (error) {
      console.warn("Web Workers unavailable, running on the main thread.", error);
      this.workers = [];
    }
  }

  #spawn() {
    const worker = new Worker(new URL("../worker.js", import.meta.url), { type: "module" });
    const slot = { worker, busy: null };
    worker.onmessage = (event) => {
      const task = slot.busy;
      slot.busy = null;
      if (task && task.id === event.data.id) {
        if (event.data.ok) task.resolve(event.data.result);
        else task.reject(new Error(event.data.error));
      }
      this.#pump();
    };
    worker.onerror = (event) => {
      const task = slot.busy;
      slot.busy = null;
      if (task) task.reject(new Error(event.message || "Worker error"));
      this.#pump();
    };
    return slot;
  }

  get available() {
    return this.workers.length > 0;
  }

  /** Queue a task; resolves with the worker's result. */
  run(type, payload, { group = "default" } = {}) {
    return new Promise((resolve, reject) => {
      const task = { id: this.nextId++, type, payload, resolve, reject, group };
      if (!this.available) {
        this.#runInline(task);
        return;
      }
      this.queue.push(task);
      this.#pump();
    });
  }

  async #runInline(task) {
    // Defer to keep the UI responsive between tasks.
    await new Promise((r) => setTimeout(r, 0));
    try {
      if (!this.fallback) this.fallback = await import("../pipeline.js");
      const { runModel, analyzeSignals, summarize } = this.fallback;
      const { relativePsd } = await import("../analysis/spectral.js");
      if (task.type === "run") task.resolve(runModel(task.payload.params, task.payload.network, task.payload.options));
      else if (task.type === "evaluate") {
        const r = runModel(task.payload.params, task.payload.network, { ...task.payload.options, skipMc: true });
        const rel = relativePsd(r.analysis.psd);
        task.resolve({ summary: r.summary, psd: { freqs: rel.freqs, power: rel.power } });
      } else if (task.type === "analyze") {
        const analysis = analyzeSignals(task.payload.channels, task.payload.fs, task.payload.options ?? {});
        task.resolve({ analysis, summary: summarize(analysis), fs: task.payload.fs });
      }
    } catch (error) {
      task.reject(error);
    }
  }

  #pump() {
    for (const slot of this.workers) {
      if (slot.busy || !this.queue.length) continue;
      const task = this.queue.shift();
      slot.busy = task;
      slot.worker.postMessage({ id: task.id, type: task.type, payload: task.payload });
    }
  }

  /** Drop queued tasks of a group and restart workers busy with that group. */
  cancel(group) {
    const dropped = this.queue.filter((t) => t.group === group);
    this.queue = this.queue.filter((t) => t.group !== group);
    for (const t of dropped) t.reject(Object.assign(new Error("cancelled"), { cancelled: true }));
    this.workers = this.workers.map((slot) => {
      if (slot.busy && slot.busy.group === group) {
        slot.worker.terminate();
        slot.busy.reject(Object.assign(new Error("cancelled"), { cancelled: true }));
        return this.#spawn();
      }
      return slot;
    });
    this.#pump();
  }
}
