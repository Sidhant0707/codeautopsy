import { clientIp, decideV1Access, type LimitResult, type V1AccessDeps } from "../api/v1-access";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const MIDNIGHT = Date.parse("2026-12-08T00:00:00Z");

type Outcome<T> = T | "throws";

function fakeDeps(opts: { key?: { id: string } | null | "throws"; keyLimit?: Outcome<LimitResult>; ipLimit?: Outcome<LimitResult> } = {}) {
  const calls: string[] = [];
  const deps: V1AccessDeps = {
    validateKey: async (raw) => {
      calls.push(`validate:${raw}`);
      if (opts.key === "throws") throw new Error("database unreachable");
      return opts.key === undefined ? { id: "key-1" } : opts.key;
    },
    limitKey: async (id) => {
      calls.push(`limitKey:${id}`);
      if (opts.keyLimit === "throws") throw new Error("redis unreachable");
      return opts.keyLimit ?? { success: true, limit: 30, remaining: 29, reset: NOW + 3_600_000 };
    },
    limitIp: async (ip) => {
      calls.push(`limitIp:${ip}`);
      if (opts.ipLimit === "throws") throw new Error("redis unreachable");
      return opts.ipLimit ?? { success: true, limit: 3, remaining: 2, reset: MIDNIGHT };
    },
  };
  return { deps, calls };
}

describe("public API access without a key", () => {
  it("lets the caller in on the per-IP daily allowance", async () => {
    const { deps, calls } = fakeDeps();
    expect(await decideV1Access(null, "203.0.113.7", deps, NOW)).toEqual({ ok: true, via: "ip", rl: { limit: 3, remaining: 2, reset: MIDNIGHT } });
    expect(calls).toEqual(["limitIp:203.0.113.7"]);
  });

  it("treats a blank Authorization header as no key", async () => {
    const { deps, calls } = fakeDeps();
    expect(await decideV1Access("   ", "203.0.113.7", deps, NOW)).toMatchObject({ ok: true, via: "ip" });
    expect(calls).toEqual(["limitIp:203.0.113.7"]);
  });

  it("refuses the caller once the daily allowance is used, saying when it resets", async () => {
    const { deps } = fakeDeps({ ipLimit: { success: false, limit: 3, remaining: 0, reset: MIDNIGHT } });
    expect(await decideV1Access(null, "203.0.113.7", deps, NOW)).toEqual({
      ok: false,
      status: 429,
      rl: { limit: 3, remaining: 0, reset: MIDNIGHT },
      body: {
        error: "Daily limit reached: 3 free analyses a day per IP address.",
        message: "It resets at 2026-12-08T00:00:00.000Z.",
        retryAfter: 12 * 3600,
      },
    });
  });

  it("fails closed when the rate limiter is unreachable", async () => {
    const { deps } = fakeDeps({ ipLimit: "throws" });
    expect(await decideV1Access(null, "203.0.113.7", deps, NOW)).toEqual({
      ok: false,
      status: 503,
      body: { error: "Rate limiter unavailable. Please retry shortly." },
    });
  });
});

describe("public API access with a key", () => {
  it("checks the key and applies the per-key limit, not the IP allowance", async () => {
    const { deps, calls } = fakeDeps();
    expect(await decideV1Access("Bearer cak_test", "203.0.113.7", deps, NOW)).toEqual({
      ok: true,
      via: "key",
      rl: { limit: 30, remaining: 29, reset: NOW + 3_600_000 },
    });
    expect(calls).toEqual(["validate:cak_test", "limitKey:key-1"]);
  });

  it("rejects a malformed header without checking anything", async () => {
    for (const header of ["Basic abc", "Bearer", "Token cak_test"]) {
      const { deps, calls } = fakeDeps();
      expect(await decideV1Access(header, "203.0.113.7", deps, NOW)).toMatchObject({ ok: false, status: 401 });
      expect(calls).toEqual([]);
    }
  });

  it("rejects an unknown or revoked key instead of falling back to the IP allowance", async () => {
    const { deps, calls } = fakeDeps({ key: null });
    expect(await decideV1Access("Bearer cak_wrong", "203.0.113.7", deps, NOW)).toEqual({
      ok: false,
      status: 403,
      body: { error: "Invalid or revoked API key." },
    });
    expect(calls).toEqual(["validate:cak_wrong"]);
  });

  it("reports when keys can't be checked", async () => {
    const { deps } = fakeDeps({ key: "throws" });
    expect(await decideV1Access("Bearer cak_test", "203.0.113.7", deps, NOW)).toMatchObject({ ok: false, status: 503 });
  });

  it("lets a valid key through when the limiter is unreachable", async () => {
    const { deps } = fakeDeps({ keyLimit: "throws" });
    expect(await decideV1Access("Bearer cak_test", "203.0.113.7", deps, NOW)).toMatchObject({ ok: true, via: "key" });
  });

  it("refuses a key over its hourly limit", async () => {
    const reset = NOW + 90_500;
    const { deps } = fakeDeps({ keyLimit: { success: false, limit: 30, remaining: 0, reset } });
    expect(await decideV1Access("Bearer cak_test", "203.0.113.7", deps, NOW)).toEqual({
      ok: false,
      status: 429,
      rl: { limit: 30, remaining: 0, reset },
      body: { error: "Rate limit exceeded.", message: `Quota resets at ${new Date(reset).toISOString()}`, retryAfter: 91 },
    });
  });
});

describe("clientIp", () => {
  it("reads the caller's address the same way as the website", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7");
    expect(clientIp(new Headers({ "x-forwarded-for": "", "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientIp(new Headers({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientIp(new Headers())).toBe("127.0.0.1");
  });
});
