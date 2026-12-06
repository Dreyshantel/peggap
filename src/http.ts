// Small fetch helper: JSON, timeout, retry on 429/5xx, TTL cache with
// in-flight de-duplication so a burst of page loads costs one API call.

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    body: string,
  ) {
    super(`HTTP ${status} from ${redact(url)}: ${body.slice(0, 200)}`);
  }
}

interface Entry {
  expires: number;
  value: Promise<unknown>;
}

const cache = new Map<string, Entry>();
const MAX_ENTRIES = 2000;

/** Drop every cached response (used by tests). */
export function clearCache() {
  cache.clear();
}

export interface FetchOptions {
  headers?: Record<string, string>;
  /** Cache lifetime in seconds. 0 disables caching. */
  ttl?: number;
  timeoutMs?: number;
  retries?: number;
  method?: "GET" | "POST";
  body?: unknown;
}

export function fetchJson<T>(url: string, opts: FetchOptions = {}): Promise<T> {
  const ttl = opts.ttl ?? 30;
  const key = `${opts.method ?? "GET"} ${url} ${opts.body ? JSON.stringify(opts.body) : ""}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (ttl > 0 && hit && hit.expires > now) return hit.value as Promise<T>;

  const value = request<T>(url, opts);
  if (ttl > 0) {
    if (cache.size >= MAX_ENTRIES) {
      for (const [k, e] of cache) if (e.expires <= now) cache.delete(k);
      if (cache.size >= MAX_ENTRIES) cache.clear();
    }
    cache.set(key, { expires: now + ttl * 1000, value });
    // Never cache failures.
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
  }
  return value;
}

async function request<T>(url: string, opts: FetchOptions): Promise<T> {
  const retries = opts.retries ?? 2;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: opts.method ?? "GET",
        headers: {
          "user-agent": "Mozilla/5.0 (PegGap hackathon app)",
          ...(opts.body ? { "content-type": "application/json" } : {}),
          ...opts.headers,
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
      });
      if (res.ok) return (await res.json()) as T;
      const body = await res.text();
      const err = new HttpError(res.status, url, body);
      if (res.status !== 429 && res.status < 500) throw err;
      lastErr = err;
      if (res.status === 429 && attempt < retries) {
        const after = Number(res.headers.get("retry-after"));
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 8) * 1000 : 1500 * 2 ** attempt);
        continue;
      }
    } catch (err) {
      if (err instanceof HttpError && err.status !== 429 && err.status < 500) throw err;
      lastErr = err;
    }
    if (attempt < retries) await sleep(600 * 2 ** attempt);
  }
  throw lastErr;
}

/** Run tasks with a concurrency limit, keeping order. Failed tasks yield undefined. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<(R | undefined)[]> {
  const out: (R | undefined)[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i]!);
      } catch {
        out[i] = undefined;
      }
    }
  });
  await Promise.all(workers);
  return out;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function redact(url: string) {
  return url.replace(/(api[_-]?key=)[^&]+/gi, "$1***");
}
