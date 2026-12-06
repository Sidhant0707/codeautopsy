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
    maxSessionMsFree: num(process.env.LIVE_MAX_SESSION_MS_FREE, 20 * 60_000),
    maxSessionMsPro: num(process.env.LIVE_MAX_SESSION_MS_PRO, 50 * 60_000),
    runsPerDayFree: num(process.env.LIVE_RUNS_PER_DAY_FREE, 3),
    runsPerDayPro: num(process.env.LIVE_RUNS_PER_DAY_PRO, 25),
  };
}

export type LiveSettings = ReturnType<typeof liveSettings>;

export function disabledMessage(provider: LiveProviderName): string | null {
  if (provider !== "none") return null;
  return "Live X-ray isn't set up on this server yet. Add E2B_API_KEY (see README → Live X-ray) to turn it on.";
}
