// lib/live/config.ts
// Live X-ray settings, all from environment variables (see README).

export const LIVE_COLLECTOR_PORT = 4711;
export const LIVE_SANDBOX_HOME = "/home/user/.codeautopsy";
export const LIVE_RUNNER_FILES = [
  "runner.mjs",
  "transform.cjs",
  "rt.js",
  "node-preload.cjs",
  "esm-hooks.mjs",
  "vite-plugin.mjs",
  "webpack-loader.cjs",
  "next-wrap.cjs",
  "node-version.cjs",
] as const;

export type LiveProviderName = "e2b" | "local" | "none";

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** A whole number of runs; 0 is allowed (e.g. LIVE_RUNS_PER_DAY_FREE=0 makes it Pro-only). */
function count(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

export function liveSettings() {
  const explicit = (process.env.LIVE_PROVIDER || "").toLowerCase();
  let provider: LiveProviderName = "none";
  if (explicit === "local") provider = "local";
  else if (explicit !== "none" && process.env.E2B_API_KEY) provider = "e2b";
  // Running other people's code on the web server itself is for local development only.
  if (provider === "local" && process.env.NODE_ENV === "production") provider = "none";
  return {
    provider,
    template: process.env.LIVE_E2B_TEMPLATE || "codeautopsy-live",
    /** A sandbox stops this long after the last keep-alive from an open tab. */
    idleTimeoutMs: num(process.env.LIVE_IDLE_TIMEOUT_MS, 10 * 60_000),
    maxSessionMsFree: num(process.env.LIVE_MAX_SESSION_MS_FREE, 10 * 60_000),
    maxSessionMsPro: num(process.env.LIVE_MAX_SESSION_MS_PRO, 30 * 60_000),
    runsPerDayFree: count(process.env.LIVE_RUNS_PER_DAY_FREE, 1),
    runsPerDayPro: count(process.env.LIVE_RUNS_PER_DAY_PRO, 10),
    /**
     * Free runs per UTC day across all free accounts together. Bounds sandbox
     * spend when lots of new people arrive at once; Specialist and admin runs
     * don't count. 0 turns free runs off.
     */
    runsPerDayFreeTotal: count(process.env.LIVE_RUNS_PER_DAY_FREE_TOTAL, 100),
  };
}

export type LiveSettings = ReturnType<typeof liveSettings>;

/** Runs a day for one free account: 0 when free runs are switched off site-wide. */
export function freeRunsPerDay(s: LiveSettings): number {
  return s.runsPerDayFreeTotal === 0 ? 0 : s.runsPerDayFree;
}

export type LivePlan = "guest" | "free" | "pro" | "admin";

/** What the current visitor may run, for the Live X-ray intro. */
export interface LiveAllowance {
  plan: LivePlan;
  /** Runs per day on this plan; null when there's no limit (admins). */
  runsPerDay: number | null;
  /** Runs left today; null when there's no limit or nobody is signed in. */
  runsLeft: number | null;
  maxSessionMinutes: number;
  /** When today's count resets (UTC midnight, the day the quota uses). */
  resetsAt: string;
  /** Today's free runs are used up across the whole site (free plan and signed-out visitors only). */
  freePoolEmpty: boolean;
}

export function allowanceFor(
  who: { signedIn: boolean; isPro: boolean; isAdmin: boolean; used: number; freeRunsUsedSitewide?: number },
  s: LiveSettings,
  now: Date = new Date(),
): LiveAllowance {
  const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
  const minutes = (ms: number) => Math.round(ms / 60_000);
  const left = (perDay: number) => Math.max(0, perDay - Math.max(0, who.used));
  if (who.signedIn && who.isAdmin) {
    return { plan: "admin", runsPerDay: null, runsLeft: null, maxSessionMinutes: minutes(s.maxSessionMsPro), resetsAt, freePoolEmpty: false };
  }
  if (who.signedIn && who.isPro) {
    return { plan: "pro", runsPerDay: s.runsPerDayPro, runsLeft: left(s.runsPerDayPro), maxSessionMinutes: minutes(s.maxSessionMsPro), resetsAt, freePoolEmpty: false };
  }
  const perDay = freeRunsPerDay(s);
  const freePoolEmpty = perDay > 0 && (who.freeRunsUsedSitewide ?? 0) >= s.runsPerDayFreeTotal;
  if (who.signedIn) {
    const runsLeft = freePoolEmpty ? 0 : left(perDay);
    return { plan: "free", runsPerDay: perDay, runsLeft, maxSessionMinutes: minutes(s.maxSessionMsFree), resetsAt, freePoolEmpty };
  }
  return { plan: "guest", runsPerDay: perDay, runsLeft: null, maxSessionMinutes: minutes(s.maxSessionMsFree), resetsAt, freePoolEmpty };
}

export function disabledMessage(provider: LiveProviderName): string | null {
  if (provider !== "none") return null;
  return "Live X-ray isn't set up on this server yet. Add E2B_API_KEY (see README → Live X-ray) to turn it on.";
}
