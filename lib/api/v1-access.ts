// lib/api/v1-access.ts
// Who may call the public analysis API (/api/v1/analyze), and how often.
//
// With an API key: the key must be valid and gets the per-key limit.
// Without one (the public CLI, curl): the same per-IP daily allowance as
// signed-out visitors on the website. Anonymous calls run on the server's own
// GitHub token, so leaving them unlimited would let one script use up that
// token's hourly budget and break analysis for everyone.

export interface LimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
}

export interface RateInfo {
  limit: number;
  remaining: number;
  reset: number;
}

export type V1Access =
  | { ok: true; via: "key" | "ip"; rl: RateInfo }
  | { ok: false; status: number; body: Record<string, unknown>; rl?: RateInfo };

export interface V1AccessDeps {
  validateKey: (raw: string) => Promise<{ id: string } | null>;
  limitKey: (keyId: string) => Promise<LimitResult>;
  limitIp: (ip: string) => Promise<LimitResult>;
}

const rateInfo = (r: LimitResult): RateInfo => ({ limit: r.limit, remaining: r.remaining, reset: r.reset });

export async function decideV1Access(
  authorization: string | null,
  ip: string,
  deps: V1AccessDeps,
  now: number = Date.now(),
): Promise<V1Access> {
  const retryAfter = (reset: number) => Math.max(0, Math.ceil((reset - now) / 1000));

  if (authorization !== null && authorization.trim() !== "") {
    const raw = authorization.match(/^Bearer\s+(\S+)/)?.[1];
    if (!raw) {
      return { ok: false, status: 401, body: { error: "Invalid Authorization header. Expected: Bearer <api_key>" } };
    }
    let key: { id: string } | null;
    try {
      key = await deps.validateKey(raw);
    } catch (err) {
      console.error("[v1/analyze] API key validation failed:", err instanceof Error ? err.message : err);
      return { ok: false, status: 503, body: { error: "Key validation service unavailable. Please retry." } };
    }
    if (!key) return { ok: false, status: 403, body: { error: "Invalid or revoked API key." } };

    // A valid key still gets through if the limiter itself is unreachable.
    const r = await deps.limitKey(key.id).catch((): LimitResult => ({ success: true, limit: 0, remaining: 0, reset: 0 }));
    if (!r.success) {
      return {
        ok: false,
        status: 429,
        rl: rateInfo(r),
        body: { error: "Rate limit exceeded.", message: `Quota resets at ${new Date(r.reset).toISOString()}`, retryAfter: retryAfter(r.reset) },
      };
    }
    return { ok: true, via: "key", rl: rateInfo(r) };
  }

  // Anonymous calls fail closed: without the limiter there's no way to protect the shared token.
  let r: LimitResult;
  try {
    r = await deps.limitIp(ip);
  } catch (err) {
    console.error("[v1/analyze] rate limiter unavailable:", err instanceof Error ? err.message : err);
    return { ok: false, status: 503, body: { error: "Rate limiter unavailable. Please retry shortly." } };
  }
  if (!r.success) {
    return {
      ok: false,
      status: 429,
      rl: rateInfo(r),
      body: {
        error: `Daily limit reached: ${r.limit} free analyses a day per IP address.`,
        message: `It resets at ${new Date(r.reset).toISOString()}.`,
        retryAfter: retryAfter(r.reset),
      },
    };
  }
  return { ok: true, via: "ip", rl: rateInfo(r) };
}

/** The caller's IP, read the same way as the website's signed-out limit, so both share one daily allowance. */
export function clientIp(headers: Headers): string {
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip") || "127.0.0.1";
}
