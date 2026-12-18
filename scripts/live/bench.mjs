// Live X-ray boot benchmark: runs the sandbox runner on a list of public repos
// and records how far each one gets (installed, started, page works, traced).
//
//   npm run live:bench -- --e2b              one E2B sandbox per repo (what users get)
//   npm run live:bench -- --local            the runner as a child process on this machine (Linux only)
//
// Options:
//   --only owner/a,owner/b   run just these repos
//   --limit N                run the first N repos of the list
//   --concurrency N          repos at a time (default: 3 on E2B, 1 locally, where apps share ports)
//   --timeout-min N          give up on a repo after N minutes (default 14)
//   --repos FILE             another repo list (default scripts/live/bench-repos.json)
//   --out DIR                where results.json and summary.md go (default: a temp folder)
//   --no-browser             check the page with plain HTTP instead of a headless browser
//   --keep                   keep each local work folder (default: deleted after the run)
//   --port-base N            first port local apps may use (default 3000)
//   --reclassify FILE        re-sort an earlier results.json with the current rules and rewrite its summary.md
//
// No secrets are given to the apps: like a first visit, each repo runs with only
// what it ships with. E2B mode reads E2B_API_KEY (and optionally GITHUB_TOKEN, used
// only on this machine to look up commits) from the environment or .env.local.

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const RUNNER_DIR = path.join(ROOT, "public", "live-runner");
const COLLECTOR_PORT_E2B = 4711;
const SANDBOX_HOME = "/home/user/.codeautopsy";

const { values: opt } = parseArgs({
  options: {
    e2b: { type: "boolean", default: false },
    local: { type: "boolean", default: false },
    only: { type: "string" },
    limit: { type: "string" },
    concurrency: { type: "string" },
    "timeout-min": { type: "string", default: "14" },
    repos: { type: "string", default: path.join(ROOT, "scripts", "live", "bench-repos.json") },
    out: { type: "string" },
    "no-browser": { type: "boolean", default: false },
    "port-base": { type: "string", default: "3000" },
    reclassify: { type: "string" },
    keep: { type: "boolean", default: false },
  },
});

if (!opt.reclassify && opt.e2b === opt.local) {
  console.error("Choose one: --e2b (sandboxes, like production) or --local (this machine).");
  process.exit(1);
}
let MODE = opt.e2b ? "e2b" : "local";
const TIMEOUT_MS = Number(opt["timeout-min"]) * 60_000;
const CONCURRENCY = Math.max(1, Number(opt.concurrency || (MODE === "e2b" ? 3 : 1)));
const OUT = path.resolve(opt.out || path.join(os.tmpdir(), "codeautopsy-bench", new Date().toISOString().replace(/[:.]/g, "-")));
const CACHE = path.join(os.tmpdir(), "codeautopsy-bench", "repos");

// ── Setup ─────────────────────────────────────────────────────────────────────

function loadEnvFiles() {
  for (const file of [".env.development.local", ".env.local", ".env.development", ".env"]) {
    try {
      process.loadEnvFile(path.join(ROOT, file)); // never overrides values already set
    } catch {
      /* no such file */
    }
  }
}

function buildRunner() {
  const r = spawnSync(process.execPath, [path.join(ROOT, "live-runner", "build.mjs")], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("Building the runner failed (live-runner/build.mjs).");
}

/** A headless browser for the page check: Playwright if installed, else Puppeteer (a dev dependency here). */
async function loadBrowser() {
  if (opt["no-browser"]) return null;
  for (const name of ["playwright", "playwright-core"]) {
    try {
      const mod = await import(name);
      const chromium = mod.chromium || mod.default?.chromium;
      if (chromium) return { launch: () => chromium.launch(), idle: (page) => page.waitForLoadState("networkidle", { timeout: 15_000 }) };
    } catch {
      /* not installed */
    }
  }
  try {
    const mod = await import("puppeteer");
    const puppeteer = mod.default || mod;
    // Chrome refuses to run as root (CI containers) without --no-sandbox.
    const args = process.getuid && process.getuid() === 0 ? ["--no-sandbox"] : [];
    return { launch: () => puppeteer.launch({ headless: true, args }), idle: (page) => page.waitForNetworkIdle({ idleTime: 500, timeout: 15_000 }) };
  } catch {
    /* not installed */
  }
  console.warn("No headless browser found (Playwright or Puppeteer), so pages are checked with plain HTTP.");
  return null;
}

/**
 * The environment a locally run app gets: this machine's, minus anything that looks
 * like a secret and the markers AI coding tools set (Next.js stops to print an upgrade
 * notice when it sees them), so the app runs as it would in a clean sandbox.
 */
function localEnv() {
  const e = { ...process.env };
  for (const k of Object.keys(e)) {
    if (/^(E2B_|CA_)|(_KEY|_TOKEN|_SECRET|PASSWORD)$|SECRET|SUPABASE|UPSTASH|STRIPE|OPENAI|ANTHROPIC|GROQ|CEREBRAS/i.test(k)) delete e[k];
    else if (/^(CLAUDE|CCR_|CURSOR_|CODEX_|AI_AGENT$|AGENT$)|^CLAUDECODE$/i.test(k)) delete e[k];
  }
  return e;
}

function freePort(start) {
  return new Promise((resolve) => {
    const tryPort = (p) => {
      const srv = net.createServer();
      srv.once("error", () => tryPort(p + 1));
      srv.once("listening", () => srv.close(() => resolve(p)));
      srv.listen(p, "0.0.0.0");
    };
    tryPort(start);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Getting the code (local mode) ─────────────────────────────────────────────

async function cloneRepo(repo, ref) {
  const dir = path.join(CACHE, repo.replace("/", "__") + (ref ? "@" + ref.replace(/[^\w.-]/g, "_") : ""));
  if (!fs.existsSync(path.join(dir, ".git"))) {
    await fsp.mkdir(CACHE, { recursive: true });
    // Submodules too, as the sandbox runner fetches them.
    const args = ["clone", "--depth", "1", "--quiet", "--recurse-submodules", "--shallow-submodules", ...(ref ? ["--branch", ref] : []), `https://github.com/${repo}.git`, dir];
    const r = spawnSync("git", args, { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    if (r.status !== 0) throw new Error(`git clone failed: ${(r.stderr || "").trim().slice(0, 200)}`);
  } else if (fs.existsSync(path.join(dir, ".gitmodules"))) {
    // A clone cached before submodules were fetched.
    spawnSync("git", ["-C", dir, "submodule", "update", "--init", "--depth", "1", "--quiet"], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  }
  const sha = spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  return { dir, sha };
}

// ── Starting a run ────────────────────────────────────────────────────────────

async function startLocal(item, slot) {
  const { dir, sha } = await cloneRepo(item.repo, item.ref);
  const runDir = await fsp.mkdtemp(path.join(os.tmpdir(), "codeautopsy-bench-run-"));
  const token = crypto.randomBytes(16).toString("hex");
  const port = await freePort(4711 + slot * 10);
  const child = spawn(process.execPath, [path.join(RUNNER_DIR, "runner.mjs")], {
    env: {
      ...localEnv(),
      CA_TOKEN: token,
      CA_COLLECTOR_PORT: String(port),
      CA_REPO_DIR: dir,
      CA_WORKDIR: path.join(runDir, "repo"),
      CA_HOST_PATTERN: "localhost:{port}",
      CA_PUBLIC_HTTPS: "0",
      CA_PORT_BASE: String(Number(opt["port-base"]) + slot * 100),
      CA_MAX_RUNTIME_MS: String(TIMEOUT_MS + 120_000),
    },
    stdio: "ignore",
    detached: true,
  });
  return {
    sha,
    collector: `http://127.0.0.1:${port}`,
    token,
    async stop() {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
      await sleep(2500);
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
      // The apps run in their own process groups: stop whatever still runs from the work folder.
      spawnSync("pkill", ["-KILL", "-f", runDir]);
      if (!opt.keep) await fsp.rm(runDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

/** The commit a repo's branch (or ref) points at, looked up from this machine; a token here stays here. */
async function resolveCommit(repo, ref) {
  const headers = { accept: "application/vnd.github+json", "user-agent": "codeautopsy-live-bench" };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(ref || "HEAD")}`, { headers });
  if (!res.ok) throw new Error(`GitHub lookup failed for ${repo} (HTTP ${res.status})${res.status === 403 ? "; set GITHUB_TOKEN for a higher rate limit" : ""}`);
  return (await res.json()).sha;
}

let e2bSdk = null;
async function startE2B(item) {
  const sha = await resolveCommit(item.repo, item.ref);
  e2bSdk ??= await import("e2b");
  const template = process.env.LIVE_E2B_TEMPLATE || "codeautopsy-live";
  const opts = {
    timeoutMs: TIMEOUT_MS + 180_000,
    metadata: { app: "codeautopsy-live-bench", repo: item.repo },
    network: { allowPublicTraffic: true, exposeLocalhostPorts: true },
  };
  let sbx;
  try {
    sbx = await e2bSdk.Sandbox.create(template, opts);
  } catch (err) {
    if (!/not found|404|does not exist/i.test(String(err))) throw err;
    sbx = await e2bSdk.Sandbox.create(opts);
  }
  try {
    const names = JSON.parse(await fsp.readFile(path.join(RUNNER_DIR, "manifest.json"), "utf8")).files;
    const files = await Promise.all(Object.keys(names).map(async (n) => ({ path: `${SANDBOX_HOME}/${n}`, data: await fsp.readFile(path.join(RUNNER_DIR, n), "utf8") })));
    await sbx.files.write(files);
    const token = crypto.randomBytes(16).toString("hex");
    const collectorHost = sbx.getHost(COLLECTOR_PORT_E2B);
    const env = {
      CA_TOKEN: token,
      CA_COLLECTOR_PORT: String(COLLECTOR_PORT_E2B),
      // Public repos download from codeload without any token, so no GitHub credential enters the sandbox.
      CA_REPO_TARBALL_URL: `https://codeload.github.com/${item.repo}/tar.gz/${sha}`,
      CA_MAX_RUNTIME_MS: String(TIMEOUT_MS + 120_000),
      CA_HOST_PATTERN: collectorHost.replace(new RegExp(`^${COLLECTOR_PORT_E2B}-`), "{port}-"),
      CA_PUBLIC_HTTPS: "1",
      CA_WORKDIR: "/home/user/repo",
    };
    await sbx.commands.run(`nohup node ${SANDBOX_HOME}/runner.mjs > ${SANDBOX_HOME}/runner.log 2>&1 &`, { cwd: "/home/user", envs: env, timeoutMs: 30_000 });
    return {
      sha,
      collector: `https://${collectorHost}`,
      token,
      async stop() {
        await sbx.kill().catch(() => {});
      },
    };
  } catch (err) {
    await sbx.kill().catch(() => {});
    throw err;
  }
}

// ── Watching a run ────────────────────────────────────────────────────────────

/** Follows the runner's event stream: stage times, the last log lines and how many trace events arrived. */
function follow(run, startedAt) {
  const seen = { stages: {}, logTail: [], spans: 0, status: null, blocked: null };
  const ctrl = new AbortController();
  (async () => {
    for (;;) {
      if (ctrl.signal.aborted) return;
      try {
        const res = await fetch(`${run.collector}/stream?t=${run.token}`, { signal: ctrl.signal });
        if (!res.ok || !res.body) throw new Error(String(res.status));
        let buf = "";
        for await (const chunk of res.body) {
          buf += Buffer.from(chunk).toString("utf8");
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const line = block.split("\n").find((l) => l.startsWith("data: "));
            if (!line) continue;
            let msg;
            try {
              msg = JSON.parse(line.slice(6));
            } catch {
              continue;
            }
            if (msg.status) {
              seen.status = msg.status;
              if (!(msg.status.stage in seen.stages)) seen.stages[msg.status.stage] = Math.round((Date.now() - startedAt) / 1000);
            }
            if (msg.type === "log") {
              seen.logTail.push(`[${msg.src}] ${msg.line}`.slice(0, 300));
              if (seen.logTail.length > 80) seen.logTail.shift();
              if (!seen.blocked && BLOCKED.test(msg.line)) seen.blocked = msg.line.slice(0, 300);
            }
            if (msg.type === "spans") seen.spans += (msg.events || []).length;
          }
        }
      } catch {
        if (ctrl.signal.aborted) return;
      }
      await sleep(2000); // the collector isn't up yet, or the stream dropped: reconnect
    }
  })();
  return { seen, close: () => ctrl.abort() };
}

async function checkPage(url, browserKit, watch) {
  if (!browserKit) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
      const html = await res.text();
      return { status: res.status, textLength: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().length, overlay: false, pageErrors: [], browser: false };
    } catch (err) {
      return { status: 0, textLength: 0, overlay: false, pageErrors: [String(err.message || err)], browser: false };
    }
  }
  const browser = await browserKit.launch();
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(String(err.message).slice(0, 300)));
    let status = 0;
    try {
      const res = await page.goto(url, { waitUntil: "load", timeout: 120_000 });
      status = res ? res.status() : 0;
    } catch (err) {
      pageErrors.push(`navigation: ${String(err.message).split("\n")[0].slice(0, 200)}`);
    }
    const spansBefore = watch.seen.spans;
    await browserKit.idle(page).catch(() => {});
    await sleep(3000);
    const info = await page
      .evaluate(() => {
        const next = document.querySelector("nextjs-portal");
        // Error dialogs only (labelled nextjs__container_errors_label, …_build_error_label, …).
        // Next 16 opens a notice that the installed version has a security fix in the same
        // dialog, with the same label id: that one is marked data-nextjs-vulnerability-label.
        const nextLabel = next && next.shadowRoot && next.shadowRoot.querySelector('[id^="nextjs__container_"][id$="_label"]:not([data-nextjs-vulnerability-label])');
        const nextDialog = nextLabel ? nextLabel.closest("[data-nextjs-dialog]") || nextLabel.parentElement : null;
        const viteEl = document.querySelector("vite-error-overlay");
        // CRA (webpack-dev-server) shows build errors in an iframe of its own.
        const craFrame = [...document.querySelectorAll("iframe")].find((f) => /webpack-dev-server-client-overlay|react-error-overlay/.test(f.id + " " + (f.src || "")));
        const overlayEl = nextDialog || (viteEl && viteEl.shadowRoot) || null;
        let overlayText = overlayEl ? String(overlayEl.textContent || "") : "";
        if (!overlayText && craFrame) {
          try {
            overlayText = craFrame.contentDocument ? craFrame.contentDocument.body.innerText : "";
          } catch {
            overlayText = "(error overlay)";
          }
        }
        const text = (document.body && document.body.innerText) || "";
        return {
          overlay: !!(nextDialog || viteEl || craFrame),
          overlayText: overlayText.replace(/\s+/g, " ").trim().slice(0, 400),
          textLength: text.trim().length,
          title: document.title,
          // rt.js only loads when an instrumented file imports it. Its events go to the
          // CodeAutopsy page that embeds the app, so this is the browser-side signal.
          browserTraced: !!(window.__CA && window.__CA.real),
        };
      })
      .catch(() => ({ overlay: false, overlayText: "", textLength: 0, title: "", browserTraced: false }));
    return { status, ...info, pageErrors: pageErrors.slice(0, 5), spansOnLoad: watch.seen.spans - spansBefore, browser: true };
  } finally {
    await browser.close();
  }
}

// ── Classifying ───────────────────────────────────────────────────────────────

const SERVICE =
  /ECONNREFUSED[^\n]{0,40}:(5432|27017|6379|3306)\b|MongooseServerSelectionError|MongoNetworkError|MongoServerSelectionError|Can't reach database server|\bP1001\b|ER_ACCESS_DENIED|getaddrinfo ENOTFOUND (postgres|db|mongo|mongodb|redis|mysql)\b/i;
// Errors apps throw when a key or URL they need is missing or still a placeholder.
const SETTINGS =
  /\b(api[ _-]?key|publishable ?key|secret ?key|URL and (API )?key|is required|are required|Missing (required )?(env|environment|config)|Invalid environment variables|environment variable|Invalid (URL|api key)|Unauthorized|401\b|invalid_client|No (API )?key|needs a value for|Please set)/i;
// This machine's network blocked a download that a sandbox would make (local runs only).
const BLOCKED = /agent proxy|ENOTFOUND (repo\.yarnpkg\.com|binaries\.prisma\.sh|fonts\.googleapis\.com|fonts\.gstatic\.com|nodejs\.org)|nodejs\.org\/download|Failed to fetch font/i;

export function classify(r) {
  if (r.runError) return "not-run";
  const err = r.error || "";
  const text = [err, r.blockedLine || "", ...(r.notes || []), ...(r.logTail || []), ...((r.page && r.page.pageErrors) || [])].join("\n");
  if (/No package\.json found|Couldn't find an app to start/.test(err)) return "no-app";
  const works = r.ready && r.page && r.page.status > 0 && r.page.status < 500 && !r.page.overlay && r.page.textLength >= 20;
  if (works) return "ok";
  if (r.mode === "local" && BLOCKED.test(text)) return "blocked-network";
  if (/^Installing dependencies (failed|in .+ (was killed|took longer))|Downloading the repository failed|Could not unpack/.test(err)) return "install-failed";
  if (SERVICE.test(text)) return "needs-service";
  const named = (r.settingNames || []).some((n) => text.includes(n));
  if ((r.missingSettings > 0 || r.placeholderSettings > 0) && (named || SETTINGS.test(text))) return "needs-settings";
  if (!r.ready) return r.timedOut || /took too long/.test(err) ? "start-timeout" : "start-failed";
  return "page-error";
}

// ── One repo ──────────────────────────────────────────────────────────────────

async function benchOne(item, slot, browserKit) {
  const startedAt = Date.now();
  const result = { repo: item.repo, group: item.group || "", mode: MODE };
  let run;
  try {
    run = MODE === "e2b" ? await startE2B(item) : await startLocal(item, slot);
  } catch (err) {
    return { ...result, runError: String(err.message || err), outcome: "not-run", seconds: 0 };
  }
  result.sha = run.sha;
  const watch = follow(run, startedAt);
  try {
    const deadline = startedAt + TIMEOUT_MS;
    let st = null;
    while (Date.now() < deadline) {
      await sleep(3000);
      st = watch.seen.status;
      if (st && (st.stage === "ready" || st.stage === "failed" || st.stage === "stopped")) break;
    }
    st = watch.seen.status || {};
    result.timedOut = !["ready", "failed", "stopped"].includes(st.stage);
    result.ready = st.stage === "ready";
    result.stage = st.stage || "no-contact";
    result.error = st.error || (result.timedOut ? `Still "${st.stage || "starting"}" after ${opt["timeout-min"]} minutes` : null);
    result.packageManager = st.packageManager || null;
    result.frontend = st.frontend ? { kind: st.frontend.kind, rel: st.frontend.rel } : null;
    result.apps = (st.apps || []).map((a) => `${a.name}:${a.kind}:${a.status}`);
    result.notes = st.notes || [];
    const vars = (st.env && st.env.vars) || [];
    result.missingSettings = vars.filter((v) => v.status === "missing").length;
    result.placeholderSettings = vars.filter((v) => v.status === "example").length;
    result.settingNames = vars.filter((v) => v.status === "missing" || v.status === "example").map((v) => v.name);
    if (result.ready && st.frontend && st.frontend.url) result.page = await checkPage(st.frontend.url, browserKit, watch);
    result.stages = watch.seen.stages;
    result.spans = watch.seen.spans;
    // Server spans reach the collector; browser tracing shows as the runtime loaded in the page.
    result.traced = watch.seen.spans > 0 || !!(result.page && result.page.browserTraced);
    result.logTail = watch.seen.logTail.slice(-60);
    result.blockedLine = watch.seen.blocked;
  } catch (err) {
    result.error = result.error || String(err.message || err);
  } finally {
    watch.close();
    await run.stop();
  }
  result.seconds = Math.round((Date.now() - startedAt) / 1000);
  result.outcome = classify(result);
  return result;
}

// ── Report ────────────────────────────────────────────────────────────────────

const OUTCOMES = ["ok", "page-error", "needs-settings", "needs-service", "start-failed", "start-timeout", "install-failed", "no-app", "blocked-network", "not-run"];

function summary(results) {
  // Repos that couldn't be fetched, or whose downloads this machine's network blocked, say nothing about the runner.
  const ran = results.filter((r) => r.outcome !== "not-run" && r.outcome !== "blocked-network");
  const skipped = results.length - ran.length;
  const count = (o) => results.filter((r) => r.outcome === o).length;
  const pct = (n) => (ran.length ? Math.round((n / ran.length) * 100) : 0);
  const started = ran.filter((r) => r.ready).length;
  const traced = ran.filter((r) => r.outcome === "ok" && r.traced).length;
  const lines = [];
  lines.push(`# Live X-ray boot benchmark (${MODE})`, "");
  lines.push(`${new Date().toISOString()} · ${ran.length} repos counted${skipped ? `, ${skipped} left out (couldn't be fetched, or this machine's network blocked a download)` : ""}`, "");
  lines.push(`- **Page works:** ${count("ok")} of ${ran.length} (${pct(count("ok"))}%)`);
  lines.push(`- **App started at all:** ${started} of ${ran.length} (${pct(started)}%)`);
  lines.push(`- **Page works and traced:** ${traced} of ${ran.length} (${pct(traced)}%)`, "");
  lines.push("| Outcome | Repos |", "| --- | --- |");
  for (const o of OUTCOMES) if (count(o)) lines.push(`| ${o} | ${count(o)} |`);
  lines.push("", "| Repo | Outcome | Kind | PM | Ready in | Traced | Missing settings | Reason |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of results) {
    const kind = r.frontend ? `${r.frontend.kind}${r.frontend.rel ? " (" + r.frontend.rel + ")" : ""}` : "";
    const reason = (r.outcome === "ok" ? "" : r.runError || r.error || (r.page ? `HTTP ${r.page.status}${r.page.overlay ? ", error overlay" + (r.page.overlayText ? ": " + r.page.overlayText : "") : ""}${r.page.pageErrors[0] ? ", " + r.page.pageErrors[0] : ""}` : ""))
      .replace(/\|/g, "/")
      .replace(/\s+/g, " ")
      .slice(0, 160);
    lines.push(`| ${r.repo} | ${r.outcome} | ${kind} | ${r.packageManager || ""} | ${r.stages && r.stages.ready != null ? r.stages.ready + " s" : ""} | ${r.traced ? "yes" : ""} | ${r.missingSettings || ""} | ${reason} |`);
  }
  return lines.join("\n") + "\n";
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function reclassify(file) {
  const data = JSON.parse(await fsp.readFile(file, "utf8"));
  MODE = data.mode || MODE;
  for (const r of data.results) r.outcome = classify(r);
  await fsp.writeFile(file, JSON.stringify(data, null, 2));
  const md = summary(data.results);
  await fsp.writeFile(path.join(path.dirname(file), "summary.md"), md);
  console.log(md);
}

async function main() {
  if (opt.reclassify) return reclassify(path.resolve(opt.reclassify));
  if (MODE === "e2b") {
    loadEnvFiles();
    if (!process.env.E2B_API_KEY) throw new Error("E2B_API_KEY isn't set. Add it to .env.local, then run this again.");
  }
  buildRunner();
  const browserKit = await loadBrowser();
  let items = JSON.parse(await fsp.readFile(path.resolve(opt.repos), "utf8")).repos;
  if (opt.only) {
    const only = new Set(opt.only.split(",").map((s) => s.trim().toLowerCase()));
    items = items.filter((i) => only.has(i.repo.toLowerCase()));
    for (const name of only) if (!items.some((i) => i.repo.toLowerCase() === name)) items.push({ repo: name });
  }
  if (opt.limit) items = items.slice(0, Number(opt.limit));
  await fsp.mkdir(OUT, { recursive: true });
  console.log(`Benchmarking ${items.length} repos (${MODE}, ${CONCURRENCY} at a time, ${opt["timeout-min"]} min each). Results: ${OUT}`);

  const results = new Array(items.length);
  let next = 0;
  const save = async () => {
    const done = results.filter(Boolean);
    await fsp.writeFile(path.join(OUT, "results.json"), JSON.stringify({ mode: MODE, at: new Date().toISOString(), results: done }, null, 2));
    await fsp.writeFile(path.join(OUT, "summary.md"), summary(done));
  };
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async (_, slot) => {
      while (next < items.length) {
        const i = next++;
        const r = await benchOne(items[i], slot, browserKit);
        results[i] = r;
        console.log(`${String(i + 1).padStart(3)}/${items.length}  ${r.outcome.padEnd(14)} ${String(r.seconds).padStart(4)} s  ${r.repo}${r.outcome === "ok" ? "" : "  — " + String(r.runError || r.error || "").slice(0, 120)}`);
        await save();
      }
    }),
  );
  await save();
  console.log("\n" + summary(results));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
