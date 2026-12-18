import { describe, expect, it } from "vitest";
import { BoardFetchError, buildUserAgent, createHttpClient, parseRetryAfter } from "../src/http";
import { FakeClock, routedFetch } from "./helpers";

const fast = { concurrency: 16, minGapMs: 0 };
const noSleep = { sleep: async () => {}, hostPolicies: { "*": fast, "apply.workable.com": fast } };

function scripted(responses: (() => Response | Promise<Response>)[]) {
  let i = 0;
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = responses[Math.min(i++, responses.length - 1)];
    if (!next) throw new Error("no response scripted");
    return next();
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("buildUserAgent", () => {
  it("includes the contact only when set", () => {
    expect(buildUserAgent("ops@example.com")).toBe(
      "QualiflyBot/1.0 (+https://app.qualifly.workers.dev; ops@example.com)",
    );
    expect(buildUserAgent(undefined)).toBe("QualiflyBot/1.0 (+https://app.qualifly.workers.dev)");
    expect(buildUserAgent("  ")).toBe("QualiflyBot/1.0 (+https://app.qualifly.workers.dev)");
  });
});

describe("createHttpClient", () => {
  it("sends the User-Agent and Accept headers, no credentials", async () => {
    const f = scripted([() => new Response("ok")]);
    const http = createHttpClient({
      userAgent: buildUserAgent("me@example.com"),
      fetchImpl: f.impl,
      ...noSleep,
    });
    expect(await http.getText("https://boards-api.greenhouse.io/v1/boards/x/jobs")).toBe("ok");
    const init = f.calls[0]?.init;
    expect(init?.headers).toEqual({
      "User-Agent": "QualiflyBot/1.0 (+https://app.qualifly.workers.dev; me@example.com)",
      Accept: "application/json",
    });
    expect(init?.credentials).toBe("omit");
  });

  it("retries 503 with jittered backoff, then succeeds", async () => {
    const sleeps: number[] = [];
    const f = scripted([() => new Response("busy", { status: 503 }), () => new Response("ok")]);
    const http = createHttpClient({
      userAgent: "t",
      fetchImpl: f.impl,
      hostPolicies: noSleep.hostPolicies,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    });
    expect(await http.getText("https://api.lever.co/v0/postings/x")).toBe("ok");
    expect(f.calls).toHaveLength(2);
    expect(sleeps).toEqual([1000]);
  });

  it("keeps jitter within ±20 % and doubles the backoff each retry", async () => {
    const sleeps: number[] = [];
    const f = scripted([() => new Response("", { status: 500 })]);
    const http = createHttpClient({
      userAgent: "t",
      fetchImpl: f.impl,
      hostPolicies: noSleep.hostPolicies,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.9999999,
    });
    await expect(http.getText("https://api.lever.co/v0/postings/x")).rejects.toMatchObject({
      kind: "http",
      status: 500,
    });
    expect(f.calls).toHaveLength(4); // 1 try + 3 retries
    expect(sleeps).toEqual([1200, 2400, 4800]);
  });

  it("honours Retry-After on 429, capped at 60 s (fake clock)", async () => {
    const clock = new FakeClock();
    const at: number[] = [];
    const responses = [
      () => new Response("", { status: 429, headers: { "Retry-After": "2" } }),
      () => new Response("", { status: 429, headers: { "Retry-After": "120" } }),
      () => new Response("done"),
    ];
    const impl = (async () => {
      at.push(clock.now());
      return (responses.shift() as () => Response)();
    }) as unknown as typeof fetch;
    const http = createHttpClient({
      userAgent: "t",
      fetchImpl: impl,
      sleep: clock.sleep,
      now: clock.now,
      hostPolicies: { "*": { concurrency: 1, minGapMs: 0 } },
    });
    expect(await clock.run(http.getText("https://apply.workable.com/api/v1/widget/accounts/x"))).toBe("done");
    // Retries start after 2 s, then after the 120 s Retry-After capped to 60 s; no double waiting.
    expect(at).toEqual([0, 2000, 62_000]);
  });

  it("pauses the whole host after a 429, so other boards wait too (fake clock)", async () => {
    const clock = new FakeClock();
    const calls: { url: string; at: number }[] = [];
    let first = true;
    const impl = (async (url: string) => {
      calls.push({ url, at: clock.now() });
      if (first) {
        first = false;
        return new Response("", { status: 429, headers: { "Retry-After": "5" } });
      }
      return new Response("ok");
    }) as unknown as typeof fetch;
    const http = createHttpClient({
      userAgent: "t",
      fetchImpl: impl,
      sleep: clock.sleep,
      now: clock.now,
      hostPolicies: { "*": { concurrency: 1, minGapMs: 0 } },
    });
    await clock.run(
      Promise.all([
        http.getText("https://apply.workable.com/api/v1/widget/accounts/a"),
        http.getText("https://apply.workable.com/api/v1/widget/accounts/b"),
      ]),
    );
    // Board a is rate-limited at t=0; board b must not start until the 5 s pause is over.
    const b = calls.find((c) => c.url.endsWith("/b"));
    expect(b?.at).toBeGreaterThanOrEqual(5000);
    expect(calls).toHaveLength(3);
  });

  it("does not retry 404 or other 4xx", async () => {
    for (const status of [404, 403, 400]) {
      const f = scripted([() => new Response("", { status })]);
      const http = createHttpClient({ userAgent: "t", fetchImpl: f.impl, ...noSleep });
      const err = await http.getText("https://api.ashbyhq.com/posting-api/job-board/x").catch((e) => e);
      expect(err).toBeInstanceOf(BoardFetchError);
      expect(err).toMatchObject({ kind: "http", status });
      expect(f.calls).toHaveLength(1);
    }
  });

  it("retries network errors and reports kind network", async () => {
    const f = scripted([
      () => {
        throw new TypeError("fetch failed");
      },
    ]);
    const http = createHttpClient({ userAgent: "t", fetchImpl: f.impl, ...noSleep, maxRetries: 2 });
    await expect(http.getText("https://api.lever.co/x")).rejects.toMatchObject({ kind: "network" });
    expect(f.calls).toHaveLength(3);
  });

  it("times out a request that never answers", async () => {
    const hanging = (async (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as unknown as typeof fetch;
    const http = createHttpClient({
      userAgent: "t",
      fetchImpl: hanging,
      ...noSleep,
      timeoutMs: 20,
      maxRetries: 1,
    });
    await expect(http.getText("https://api.lever.co/x")).rejects.toMatchObject({ kind: "timeout" });
  });

  it("limits concurrency and spaces request starts per host (fake clock)", async () => {
    const clock = new FakeClock();
    const starts: { host: string; at: number }[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const impl = (async (url: string) => {
      starts.push({ host: new URL(url).host, at: clock.now() });
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await clock.sleep(400); // the server takes 400 ms
      inFlight--;
      return new Response("ok");
    }) as unknown as typeof fetch;
    const http = createHttpClient({
      userAgent: "t",
      fetchImpl: impl,
      sleep: clock.sleep,
      now: clock.now,
      hostPolicies: { "*": { concurrency: 2, minGapMs: 250 } },
    });
    const urls = Array.from({ length: 6 }, (_, i) => `https://boards-api.greenhouse.io/v1/boards/b${i}/jobs`);
    await clock.run(Promise.all(urls.map((u) => http.getText(u))));
    expect(maxInFlight).toBe(2);
    const at = starts.map((s) => s.at);
    for (let i = 1; i < at.length; i++)
      expect((at[i] as number) - (at[i - 1] as number)).toBeGreaterThanOrEqual(250);
  });

  it("reads apply.workable.com one request at a time, at least 1 s apart, by default", async () => {
    const clock = new FakeClock();
    const starts: { host: string; at: number }[] = [];
    const inFlight = new Map<string, number>();
    const maxInFlight = new Map<string, number>();
    const impl = (async (url: string) => {
      const host = new URL(url).host;
      starts.push({ host, at: clock.now() });
      inFlight.set(host, (inFlight.get(host) ?? 0) + 1);
      maxInFlight.set(host, Math.max(maxInFlight.get(host) ?? 0, inFlight.get(host) ?? 0));
      await clock.sleep(100);
      inFlight.set(host, (inFlight.get(host) ?? 1) - 1);
      return new Response("ok");
    }) as unknown as typeof fetch;
    const http = createHttpClient({ userAgent: "t", fetchImpl: impl, sleep: clock.sleep, now: clock.now });
    const workable = ["a", "b", "c"].map((s) => `https://apply.workable.com/api/v1/widget/accounts/${s}`);
    const ashby = ["x", "y"].map((s) => `https://api.ashbyhq.com/posting-api/job-board/${s}`);
    await clock.run(Promise.all([...workable, ...ashby].map((u) => http.getText(u))));

    const wk = starts.filter((s) => s.host === "apply.workable.com").map((s) => s.at);
    expect(wk).toEqual([0, 1000, 2000]);
    expect(maxInFlight.get("apply.workable.com")).toBe(1);
    // Other hosts use the default policy (4 at once, 250 ms apart) and are not held up by Workable.
    const ab = starts.filter((s) => s.host === "api.ashbyhq.com").map((s) => s.at);
    expect(ab).toEqual([0, 250]);
  });

  it("parses Retry-After seconds and HTTP dates", () => {
    expect(parseRetryAfter("5", 0)).toBe(5000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4000)).toBe(6000);
    expect(parseRetryAfter("soon", 0)).toBeNull();
    expect(parseRetryAfter(null, 0)).toBeNull();
  });

  it("routes fixture URLs (helper sanity)", async () => {
    const f = routedFetch({ "example.com/a": "A" });
    const http = createHttpClient({ userAgent: "t", fetchImpl: f, ...noSleep });
    expect(await http.getText("https://example.com/a?x=1")).toBe("A");
    await expect(http.getText("https://example.com/b")).rejects.toMatchObject({ status: 404 });
  });
});
