export const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function fetchJson(url, opts = {}, { timeoutMs = 12000, retries = 2 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...opts, signal: ctrl.signal, headers: { accept: 'application/json', ...(opts.headers || {}) } });
      const text = await res.text();
      if (res.status === 429) throw Object.assign(new Error(`429 rate limited: ${url}`), { retryable: true });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} ${url}: ${text.slice(0, 200)}`), { retryable: res.status >= 500 });
      return text ? JSON.parse(text) : null;
    } catch (e) {
      lastErr = e;
      const retryable = e.retryable || e.name === 'AbortError' || /fetch failed|ECONNRESET|ETIMEDOUT/i.test(String(e.message));
      if (!retryable || attempt === retries) break;
      await sleep(600 * (attempt + 1) ** 2);
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr;
}

export const shortAddr = a => (a && a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a || '');

export const fmtPct = n => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;

export function todayKey(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

/** Simple sliding-window rate limiter: at most `max` calls per `perMs`. */
export function rateLimiter(max, perMs) {
  const stamps = [];
  return async function take() {
    for (;;) {
      const now = Date.now();
      while (stamps.length && now - stamps[0] > perMs) stamps.shift();
      if (stamps.length < max) { stamps.push(now); return; }
      await sleep(perMs - (now - stamps[0]) + 5);
    }
  };
}
