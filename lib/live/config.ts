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
  };
}

export type LiveSettings = ReturnType<typeof liveSettings>;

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
}

export function allowanceFor(
  who: { signedIn: boolean; isPro: boolean; isAdmin: boolean; used: number },
  s: LiveSettings,
  now: Date = new Date(),
): LiveAllowance {
  const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
  const minutes = (ms: number) => Math.round(ms / 60_000);
  const left = (perDay: number) => Math.max(0, perDay - Math.max(0, who.used));
  if (who.signedIn && who.isAdmin) {
    return { plan: "admin", runsPerDay: null, runsLeft: null, maxSessionMinutes: minutes(s.maxSessionMsPro), resetsAt };
  }
  if (who.signedIn && who.isPro) {
    return { plan: "pro", runsPerDay: s.runsPerDayPro, runsLeft: left(s.runsPerDayPro), maxSessionMinutes: minutes(s.maxSessionMsPro), resetsAt };
  }
  if (who.signedIn) {
    return { plan: "free", runsPerDay: s.runsPerDayFree, runsLeft: left(s.runsPerDayFree), maxSessionMinutes: minutes(s.maxSessionMsFree), resetsAt };
  }
  return { plan: "guest", runsPerDay: s.runsPerDayFree, runsLeft: null, maxSessionMinutes: minutes(s.maxSessionMsFree), resetsAt };
}

export function disabledMessage(provider: LiveProviderName): string | null {
  if (provider !== "none") return null;
  return "Live X-ray isn't set up on this server yet. Add E2B_API_KEY (see README → Live X-ray) to turn it on.";
}
