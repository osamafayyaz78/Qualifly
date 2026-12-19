/**
 * Polite HTTP client for the job-board APIs (Spec 01 §5.3, Q8).
 *
 * - Per-host limits: at most `concurrency` requests in flight and at least `minGapMs` between request starts.
 * - Retries 429, 5xx, network errors and timeouts with exponential backoff (1 s, 2 s, 4 s ± 20 %), honouring
 *   `Retry-After` up to 60 s. Other 4xx responses are not retried.
 * - Web APIs only (fetch, AbortController), so it also runs on Workers (Spec 06).
 */

export interface HostPolicy {
  concurrency: number;
  minGapMs: number;
}

export interface HttpClientOptions {
  /** Build it with `buildUserAgent(CRAWLER_CONTACT)`. */
  userAgent: string;
  /** Tests inject recorded responses here. */
  fetchImpl?: typeof fetch;
  /** Tests inject a fake clock: `sleep` and `now` must come from the same clock. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Returns a number in [0, 1); used for backoff jitter. */
  random?: () => number;
  /** Per attempt, including reading the body. Default 20 000. */
  timeoutMs?: number;
  /** Default 3. */
  maxRetries?: number;
  /** Merged over DEFAULT_HOST_POLICIES. The key "*" is the policy for every host without its own entry. */
  hostPolicies?: Record<string, HostPolicy>;
}

export interface HttpClient {
  /** Returns the body of a 2xx response. Throws BoardFetchError after retries. */
  getText(url: string): Promise<string>;
}

export type BoardFetchErrorKind = "http" | "network" | "timeout" | "json" | "schema";

/** Any failure to read a board: HTTP status, network, timeout, unparseable JSON or an unexpected shape. */
export class BoardFetchError extends Error {
  readonly kind: BoardFetchErrorKind;
  readonly status?: number;

  constructor(kind: BoardFetchErrorKind, message: string, status?: number) {
    super(message);
    this.name = "BoardFetchError";
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

export const CRAWLER_HOME = "https://app.qualifly.workers.dev";

/** `QualiflyBot/1.0 (+https://app.qualifly.workers.dev; <contact>)`; the contact is left out when unset. */
export function buildUserAgent(contact?: string | null): string {
  const c = contact?.trim();
  return `QualiflyBot/1.0 (+${CRAWLER_HOME}${c ? `; ${c}` : ""})`;
}

export const DEFAULT_HOST_POLICY: HostPolicy = { concurrency: 4, minGapMs: 250 };
export const DEFAULT_HOST_POLICIES: Record<string, HostPolicy> = {
  "*": DEFAULT_HOST_POLICY,
  // November 2026 crawl hit Workable 429s with looser limits (Spec 01 §5.3).
  "apply.workable.com": { concurrency: 1, minGapMs: 1000 },
};

const BACKOFF_MS = [1000, 2000, 4000];
const RETRY_AFTER_CAP_MS = 60_000;

/** Concurrency + minimum gap between starts, for one host. */
class HostGate {
  private active = 0;
  private nextStart = 0;
  private readonly waiters: (() => void)[] = [];

  constructor(
    private readonly policy: HostPolicy,
    private readonly now: () => number,
    private readonly sleep: (ms: number) => Promise<void>,
  ) {}

  async acquire(): Promise<void> {
    while (this.active >= Math.max(1, this.policy.concurrency)) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active++;
    const now = this.now();
    const start = Math.max(now, this.nextStart);
    this.nextStart = start + this.policy.minGapMs;
    if (start > now) await this.sleep(start - now);
  }

  release(): void {
    this.active--;
    this.waiters.shift()?.();
  }

  /** After a 429, no request to this host starts before `ms` from now (all boards share the gate). */
  pauseFor(ms: number): void {
    this.nextStart = Math.max(this.nextStart, this.now() + ms);
  }
}

/** Seconds or an HTTP date; returns milliseconds from now, or null when absent or unreadable. */
export function parseRetryAfter(value: string | null, now: number): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000);
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

const shortUrl = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    return url.slice(0, 120);
  }
};

export function createHttpClient(opts: HttpClientOptions): HttpClient {
  const doFetch = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const random = opts.random ?? Math.random;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const maxRetries = opts.maxRetries ?? 3;
  const policies = { ...DEFAULT_HOST_POLICIES, ...opts.hostPolicies };
  const gates = new Map<string, HostGate>();
  const headers = { "User-Agent": opts.userAgent, Accept: "application/json" };

  const gateFor = (host: string): HostGate => {
    let gate = gates.get(host);
    if (!gate) {
      gate = new HostGate(policies[host] ?? policies["*"] ?? DEFAULT_HOST_POLICY, now, sleep);
      gates.set(host, gate);
    }
    return gate;
  };

  type Attempt =
    { ok: true; body: string } | { ok: false; error: BoardFetchError; retryAfterMs: number | null };

  const attempt = async (url: string): Promise<Attempt> => {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const res = await doFetch(url, {
        method: "GET",
        headers,
        redirect: "follow",
        credentials: "omit",
        signal: controller.signal,
      });
      if (res.ok) return { ok: true, body: await res.text() };
      // Drain the body so the connection can be reused; ignore failures.
      await res.text().catch(() => "");
      const error = new BoardFetchError("http", `HTTP ${res.status} from ${shortUrl(url)}`, res.status);
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable) throw error;
      return { ok: false, error, retryAfterMs: parseRetryAfter(res.headers.get("retry-after"), now()) };
    } catch (err) {
      if (err instanceof BoardFetchError) throw err;
      const error = timedOut
        ? new BoardFetchError("timeout", `Timed out after ${timeoutMs} ms: ${shortUrl(url)}`)
        : new BoardFetchError(
            "network",
            `Network error for ${shortUrl(url)}: ${err instanceof Error ? err.message : String(err)}`,
          );
      return { ok: false, error, retryAfterMs: null };
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    async getText(url: string): Promise<string> {
      let host: string;
      try {
        host = new URL(url).host;
      } catch {
        throw new BoardFetchError("network", `Invalid URL: ${url.slice(0, 120)}`);
      }
      const gate = gateFor(host);
      for (let i = 0; ; i++) {
        await gate.acquire();
        let result: Attempt;
        try {
          result = await attempt(url);
        } finally {
          gate.release();
        }
        if (result.ok) return result.body;
        if (i >= maxRetries) throw result.error;
        const base = BACKOFF_MS[Math.min(i, BACKOFF_MS.length - 1)] ?? 4000;
        const jittered = Math.round(base * (0.8 + 0.4 * random()));
        const delay =
          result.retryAfterMs !== null ? Math.min(result.retryAfterMs, RETRY_AFTER_CAP_MS) : jittered;
        if (result.error.status === 429) {
          // A rate limit applies to the host: pause the host's gate, so every board waits (this request
          // included, when it acquires the gate again), rather than sleeping here as well.
          gate.pauseFor(delay);
        } else {
          await sleep(delay);
        }
      }
    },
  };
}
