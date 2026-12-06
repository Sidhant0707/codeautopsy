// lib/live/providers.ts
// Starts, extends and stops Live X-ray sandboxes. Server-only.
//   e2b   – an E2B microVM per session (production)
//   local – the same runner as a child process on this machine (opt-in, dev only)

import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import crypto from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { LIVE_COLLECTOR_PORT, LIVE_RUNNER_FILES, LIVE_SANDBOX_HOME, type LiveSettings } from "./config";

export interface StartArgs {
  owner: string;
  repo: string;
  commitSha: string;
  tarballUrl: string;
  /** Short-lived download token for private repos (GitHub App). Never a long-lived token. */
  downloadToken?: string;
  collectorToken: string;
  parentOrigin: string;
  userId: string;
  maxSessionMs: number;
  requestOrigin: string;
}

export interface StartedSandbox {
  sandboxId: string;
  provider: "e2b" | "local";
  collectorUrl: string;
  hostPattern: string;
  https: boolean;
  template?: string;
}

// ── Runner files ──────────────────────────────────────────────────────────────

let assetCache: Record<string, string> | null = null;

/** Reads the sandbox files from public/live-runner (or fetches them from this deployment). */
export async function loadRunnerAssets(origin: string): Promise<Record<string, string>> {
  if (assetCache) return assetCache;
  const out: Record<string, string> = {};
  for (const name of LIVE_RUNNER_FILES) {
    try {
      out[name] = await fs.readFile(path.join(process.cwd(), "public", "live-runner", name), "utf8");
    } catch {
      const res = await fetch(new URL(`/live-runner/${name}`, origin), { cache: "no-store" });
      if (!res.ok) throw new Error(`Couldn't load the Live X-ray runner file ${name} (HTTP ${res.status}). Run "npm run live:build".`);
      out[name] = await res.text();
    }
  }
  assetCache = out;
  return out;
}

function runnerEnv(args: StartArgs, extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {
    CA_TOKEN: args.collectorToken,
    CA_COLLECTOR_PORT: String(LIVE_COLLECTOR_PORT),
    CA_REPO_TARBALL_URL: args.tarballUrl,
    CA_PARENT_ORIGIN: args.parentOrigin,
    CA_MAX_RUNTIME_MS: String(args.maxSessionMs),
    ...extra,
  };
  if (args.downloadToken) env.CA_GITHUB_TOKEN = args.downloadToken;
  return env;
}

// ── E2B ───────────────────────────────────────────────────────────────────────

async function startE2B(args: StartArgs, settings: LiveSettings): Promise<StartedSandbox> {
  const { Sandbox } = await import("e2b");
  const opts = {
    timeoutMs: settings.idleTimeoutMs,
    metadata: { app: "codeautopsy-live", userId: args.userId, repo: `${args.owner}/${args.repo}` },
    // The browser loads the app (iframe) and the event stream straight from the
    // sandbox's URLs, and can't add E2B's e2b-traffic-access-token header to
    // either, so the URLs must be public (unguessable, and the event stream has
    // its own token). E2B projects created since October 2026 default to
    // private URLs; an explicit value overrides the project default.
    network: { allowPublicTraffic: true, exposeLocalhostPorts: true },
  };
  let template = settings.template;
  let sbx;
  try {
    sbx = await Sandbox.create(template, opts);
  } catch (err) {
    // The custom template hasn't been built yet: fall back to E2B's default image.
    if (!/not found|404|does not exist/i.test(String(err))) throw err;
    template = "base";
    sbx = await Sandbox.create(opts);
  }
  try {
    const assets = await loadRunnerAssets(args.requestOrigin);
    await sbx.files.write(Object.entries(assets).map(([name, data]) => ({ path: `${LIVE_SANDBOX_HOME}/${name}`, data })));
    const collectorHost = sbx.getHost(LIVE_COLLECTOR_PORT);
    const hostPattern = collectorHost.replace(new RegExp(`^${LIVE_COLLECTOR_PORT}-`), "{port}-");
    // nohup + & so the runner keeps going after this request ends.
    await sbx.commands.run(`nohup node ${LIVE_SANDBOX_HOME}/runner.mjs > ${LIVE_SANDBOX_HOME}/runner.log 2>&1 &`, {
      cwd: "/home/user",
      envs: runnerEnv(args, { CA_HOST_PATTERN: hostPattern, CA_PUBLIC_HTTPS: "1", CA_WORKDIR: "/home/user/repo" }),
      timeoutMs: 30_000,
    });
    return { sandboxId: sbx.sandboxId, provider: "e2b", collectorUrl: `https://${collectorHost}`, hostPattern, https: true, template };
  } catch (err) {
    await sbx.kill().catch(() => {});
    throw err;
  }
}

// ── Local (development only) ──────────────────────────────────────────────────

interface LocalRun {
  child: ChildProcess;
  timer: NodeJS.Timeout;
  dir: string;
}
const localRuns: Map<string, LocalRun> =
  ((globalThis as Record<string, unknown>).__codeautopsyLocalRuns as Map<string, LocalRun>) ||
  ((globalThis as Record<string, unknown>).__codeautopsyLocalRuns = new Map<string, LocalRun>());

function freePort(start: number): Promise<number> {
  return new Promise((resolve) => {
    const tryPort = (p: number) => {
      const srv = net.createServer();
      srv.once("error", () => tryPort(p + 1));
      srv.once("listening", () => srv.close(() => resolve(p)));
      srv.listen(p, "0.0.0.0");
    };
    tryPort(start);
  });
}

async function startLocal(args: StartArgs): Promise<StartedSandbox> {
  const id = "local-" + crypto.randomBytes(6).toString("hex");
  const dir = path.join(os.tmpdir(), "codeautopsy-live", id);
  const home = path.join(dir, ".codeautopsy");
  await fs.mkdir(home, { recursive: true });
  const assets = await loadRunnerAssets(args.requestOrigin);
  for (const [name, data] of Object.entries(assets)) await fs.writeFile(path.join(home, name), data);
  const port = await freePort(LIVE_COLLECTOR_PORT);
  const env = {
    ...process.env,
    ...runnerEnv(args, { CA_HOST_PATTERN: "localhost:{port}", CA_PUBLIC_HTTPS: "0", CA_WORKDIR: path.join(dir, "repo") }),
    CA_COLLECTOR_PORT: String(port),
    NODE_OPTIONS: "",
  };
  const child = spawn(process.execPath, [path.join(home, "runner.mjs")], { env, stdio: "ignore", detached: true });
  child.unref();
  const timer = setTimeout(() => void stopLocal(id), args.maxSessionMs);
  timer.unref?.();
  localRuns.set(id, { child, timer, dir });
  return { sandboxId: id, provider: "local", collectorUrl: `http://localhost:${port}`, hostPattern: "localhost:{port}", https: false };
}

async function stopLocal(id: string): Promise<void> {
  const run = localRuns.get(id);
  if (!run) return;
  localRuns.delete(id);
  clearTimeout(run.timer);
  try {
    if (run.child.pid) process.kill(-run.child.pid, "SIGTERM");
  } catch {
    /* already stopped */
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function startSandbox(settings: LiveSettings, args: StartArgs): Promise<StartedSandbox> {
  if (settings.provider === "e2b") return startE2B(args, settings);
  if (settings.provider === "local") return startLocal(args);
  throw new Error("Live X-ray is not configured.");
}

export async function keepAlive(provider: "e2b" | "local", sandboxId: string, ms: number): Promise<void> {
  if (provider === "e2b") {
    const { Sandbox } = await import("e2b");
    await Sandbox.setTimeout(sandboxId, ms);
  }
}

export async function stopSandbox(provider: "e2b" | "local", sandboxId: string): Promise<void> {
  if (provider === "e2b") {
    const { Sandbox } = await import("e2b");
    await Sandbox.kill(sandboxId).catch(() => false);
    return;
  }
  await stopLocal(sandboxId);
}
