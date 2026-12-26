const sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

/**
 * Maintains one upstream connection to mihomo's real `/traffic` stream.
 * Browser clients subscribe over ordinary same-origin SSE, so the controller
 * address and its bearer secret never leave this process.
 */
export class TrafficHub {
  constructor({ client, fetchImpl = globalThis.fetch, historySize = 120, logger = console }) {
    this.client = client;
    this.fetchImpl = fetchImpl;
    this.historySize = historySize;
    this.logger = logger;
    this.clients = new Set();
    this.controller = null;
    this.runtime = null;
    this.current = { up: 0, down: 0, upTotal: 0, downTotal: 0, ts: null };
    this.history = [];
    this.live = false;
    this.stopped = false;
    this.retryMs = 500;
    this.keepAlive = null;
  }

  start() {
    if (this.runtime) return;
    this.stopped = false;
    this.controller = new AbortController();
    this.runtime = this.#run(this.controller.signal);
    this.keepAlive = setInterval(() => {
      for (const client of this.clients) {
        try { client.write(': keep-alive\n\n'); } catch { this.clients.delete(client); }
      }
    }, 20000);
    this.keepAlive.unref?.();
  }

  async #run(signal) {
    while (!this.stopped && !signal.aborted) {
      try {
        await this.#consume(signal);
        this.#markOffline();
        this.retryMs = 500;
      } catch (error) {
        this.#markOffline();
        if (!this.stopped && !signal.aborted) {
          this.logger.warn?.(`[traffic] upstream stream unavailable; retrying (${error.name || 'Error'}).`);
        }
      }
      if (this.stopped || signal.aborted) break;
      await sleep(this.retryMs, signal);
      this.retryMs = Math.min(this.retryMs * 1.8, 5000);
    }
  }

  async #consume(signal) {
    const headers = {};
    if (this.client.secret) headers.Authorization = `Bearer ${this.client.secret}`;
    const response = await this.fetchImpl(`${this.client.baseUrl}/traffic`, {
      headers,
      signal,
    });
    if (!response.ok || !response.body) {
      throw new Error(`traffic stream HTTP ${response.status}`);
    }
    this.live = true;
    this.retryMs = 500;
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of response.body) {
      if (signal.aborted) break;
      pending += decoder.decode(chunk, { stream: true });
      let newline;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline).trim();
        pending = pending.slice(newline + 1);
        if (line) this.#ingest(line);
      }
    }
  }

  #ingest(line) {
    let sample;
    try {
      sample = JSON.parse(line);
    } catch {
      return;
    }
    if (!sample || typeof sample !== 'object') return;
    const numeric = ['up', 'down', 'upTotal', 'downTotal'];
    if (numeric.some((key) => !Number.isFinite(sample[key]))) return;
    const current = {
      up: Math.max(0, sample.up),
      down: Math.max(0, sample.down),
      upTotal: Math.max(0, sample.upTotal ?? 0),
      downTotal: Math.max(0, sample.downTotal ?? 0),
      ts: Date.now(),
    };
    this.current = current;
    this.history.push({ ts: current.ts, up: current.up, down: current.down });
    if (this.history.length > this.historySize) this.history.splice(0, this.history.length - this.historySize);
    this.#broadcast('traffic', this.snapshot());
  }

  snapshot() {
    return {
      current: { ...this.current },
      history: this.history.map((point) => ({ ...point })),
      live: this.live,
    };
  }

  #markOffline() {
    if (!this.live) return;
    this.live = false;
    this.#broadcast('traffic', this.snapshot());
  }

  attach(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    res.write(`event: traffic\ndata: ${JSON.stringify(this.snapshot())}\n\n`);
    this.clients.add(res);
    req.on('close', () => this.clients.delete(res));
  }

  #broadcast(event, payload) {
    const message = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      try {
        client.write(message);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  stop() {
    this.stopped = true;
    this.controller?.abort();
    this.runtime = null;
    if (this.keepAlive) clearInterval(this.keepAlive);
    this.keepAlive = null;
    for (const client of this.clients) {
      try { client.end(); } catch { /* already closed */ }
    }
    this.clients.clear();
  }
}
