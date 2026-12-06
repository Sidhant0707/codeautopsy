#!/usr/bin/env node
// CodeAutopsy Live runner. Runs inside the sandbox (E2B, or a local folder in
// development) and:
//   1. downloads the repository at the analysed commit,
//   2. works out the package manager and which apps to start (Next.js, Vite,
//      Create React App, Node servers),
//   3. installs dependencies, wires in the instrumentation and starts the apps,
//   4. runs a small "collector" HTTP server that the CodeAutopsy page talks to:
//      build progress, server-side trace events and source files.
//
// Configuration comes from environment variables (see README "Live X-ray").
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const env = process.env;

const TOKEN = env.CA_TOKEN || crypto.randomBytes(16).toString("hex");
const COLLECTOR_PORT = Number(env.CA_COLLECTOR_PORT || 4711);
const WORK = path.resolve(env.CA_WORKDIR || path.join(os.homedir(), "repo"));
const TARBALL = env.CA_REPO_TARBALL_URL || "";
const SOURCE_DIR = env.CA_REPO_DIR || "";
const HOST_PATTERN = env.CA_HOST_PATTERN || ""; // "{port}-<sandbox>.e2b.app" or "localhost:{port}"
const PUBLIC_HTTPS = env.CA_PUBLIC_HTTPS !== "0";
const PARENT_ORIGIN = env.CA_PARENT_ORIGIN || "";
const MAX_RUNTIME_MS = Number(env.CA_MAX_RUNTIME_MS || 60 * 60 * 1000);
const INSTALL_TIMEOUT_MS = Number(env.CA_INSTALL_TIMEOUT_MS || 8 * 60 * 1000);
const START_TIMEOUT_MS = Number(env.CA_START_TIMEOUT_MS || 4 * 60 * 1000);
const PORT_BASE = Number(env.CA_PORT_BASE || 0); // local mode: start port search here
let githubToken = env.CA_GITHUB_TOKEN || "";
delete process.env.CA_GITHUB_TOKEN;

const ON_E2B = !!HOST_PATTERN && !HOST_PATTERN.startsWith("localhost");

// ── State, logs and the event stream ──────────────────────────────────────────
const state = {
  stage: "booting",
  message: "Starting the sandbox",
  error: null,
  startedAt: Date.now(),
  readyAt: null,
  packageManager: null,
  frontend: null,
  apps: [],
  notes: [],
};
const history = [];
const clients = new Set();
let seq = 0;

function record(type, payload) {
  const msg = { seq: ++seq, type, ...payload };
  history.push(msg);
  if (history.length > 6000) history.splice(0, history.length - 6000);
  const line = "data: " + JSON.stringify(msg) + "\n\n";
  for (const res of clients) res.write(line);
}
function publicState() {
  return {
    stage: state.stage,
    message: state.message,
    error: state.error,
    startedAt: state.startedAt,
    readyAt: state.readyAt,
    packageManager: state.packageManager,
    frontend: state.frontend,
    apps: state.apps.map(({ name, kind, rel, port, command, status }) => ({ name, kind, rel, port, command, status })),
    notes: state.notes,
  };
}
function log(line, src = "runner") {
  const text = String(line).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").slice(0, 2000);
  if (!text.trim()) return;
  record("log", { t: Date.now(), src, line: text });
  if (env.CA_ECHO_LOGS === "1") process.stdout.write(`[${src}] ${text}\n`);
}
function setStage(stage, message, extra) {
  Object.assign(state, { stage, message }, extra || {});
  record("status", { status: publicState() });
  log(message, "runner");
}
function note(text) {
  state.notes.push(text);
  record("status", { status: publicState() });
}

// ── Collector HTTP server ─────────────────────────────────────────────────────
function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function cors(res) {
  res.setHeader("access-control-allow-origin", PARENT_ORIGIN || "*");
  res.setHeader("access-control-allow-headers", "x-ca-token, content-type");
  res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  res.setHeader("vary", "origin");
}
function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}
function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const DENY_SOURCE = /(^|\/)(\.env[^/]*|\.git|\.codeautopsy|node_modules)(\/|$)|\.(pem|key|p12|pfx|keystore|jks)$|(^|\/)id_(rsa|ed25519|ecdsa)/i;

async function handleSource(res, rel) {
  const clean = path.posix.normalize("/" + String(rel || "")).slice(1);
  if (!clean || clean.startsWith("..") || DENY_SOURCE.test(clean)) return sendJson(res, 403, { error: "not allowed" });
  const file = path.join(WORK, clean);
  if (!file.startsWith(WORK + path.sep)) return sendJson(res, 403, { error: "not allowed" });
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) return sendJson(res, 404, { error: "not a file" });
    if (st.size > 400 * 1024) return sendJson(res, 413, { error: "file too large", size: st.size });
    const content = await fsp.readFile(file, "utf8");
    return sendJson(res, 200, { path: clean, content, size: st.size });
  } catch {
    return sendJson(res, 404, { error: "not found" });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://collector");
  cors(res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }
  if (url.pathname === "/" || url.pathname === "/health") return sendJson(res, 200, { ok: true, stage: state.stage });
  const token = req.headers["x-ca-token"] || url.searchParams.get("t") || "";
  if (!safeEqual(token, TOKEN)) return sendJson(res, 401, { error: "unauthorized" });

  if (url.pathname === "/status") return sendJson(res, 200, { ...publicState(), now: Date.now() });

  if (url.pathname === "/stream") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const since = Number(url.searchParams.get("since") || 0);
    res.write(": connected\n\n");
    res.write("data: " + JSON.stringify({ seq: seq, type: "hello", status: publicState(), now: Date.now() }) + "\n\n");
    for (const msg of history) if (msg.seq > since) res.write("data: " + JSON.stringify(msg) + "\n\n");
    clients.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 15000);
    req.on("close", () => {
      clearInterval(ping);
      clients.delete(res);
    });
    return;
  }

  if (url.pathname === "/ingest" && req.method === "POST") {
    try {
      const body = JSON.parse(await readBody(req));
      const events = Array.isArray(body.events) ? body.events.slice(0, 5000) : [];
      if (events.length) {
        for (const ev of events) if (!ev.svc && body.svc) ev.svc = body.svc;
        record("spans", { events });
      }
      return sendJson(res, 200, { ok: true, accepted: events.length });
    } catch {
      return sendJson(res, 400, { error: "bad request" });
    }
  }

  if (url.pathname === "/source") return handleSource(res, url.searchParams.get("path"));

  if (url.pathname === "/stop" && req.method === "POST") {
    sendJson(res, 200, { ok: true });
    return shutdown("Stopped from CodeAutopsy");
  }
  return sendJson(res, 404, { error: "not found" });
});

// ── Helpers ───────────────────────────────────────────────────────────────────
const exists = (p) => fs.existsSync(p);
async function readJson(p) {
  try {
    return JSON.parse(await fsp.readFile(p, "utf8"));
  } catch {
    return null;
  }
}
function deps(pkg) {
  return { ...(pkg && pkg.dependencies), ...(pkg && pkg.devDependencies) };
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const children = new Set();

function run(cmd, args, { cwd, env: extraEnv, label, timeoutMs, onLine } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: extraEnv, stdio: ["ignore", "pipe", "pipe"], detached: true });
    } catch (err) {
      log(`${cmd}: ${err.message}`, label);
      return resolve({ code: -1, tail: [err.message] });
    }
    children.add(child);
    const tail = [];
    const onData = (buf) => {
      for (const line of String(buf).split(/\r?\n/)) {
        if (!line.trim()) continue;
        tail.push(line);
        if (tail.length > 60) tail.shift();
        log(line, label);
        if (onLine) onLine(line);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    let timer = null;
    if (timeoutMs) {
      timer = setTimeout(() => {
        log(`Timed out after ${Math.round(timeoutMs / 1000)} s`, label);
        killTree(child);
      }, timeoutMs);
    }
    child.on("error", (err) => {
      log(`${cmd}: ${err.message}`, label);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      children.delete(child);
      resolve({ code: code ?? -1, tail });
    });
  });
}

function startProcess(name, cmd, args, { cwd, env: extraEnv }) {
  const child = spawn(cmd, args, { cwd, env: extraEnv, stdio: ["ignore", "pipe", "pipe"], detached: true });
  children.add(child);
  const tail = [];
  const onData = (buf) => {
    for (const line of String(buf).split(/\r?\n/)) {
      if (!line.trim()) continue;
      tail.push(line);
      if (tail.length > 80) tail.shift();
      log(line, name);
    }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("error", (err) => log(`${cmd}: ${err.message}`, name));
  child.on("close", (code) => {
    children.delete(child);
    log(`exited with code ${code}`, name);
    const app = state.apps.find((a) => a.name === name);
    if (app) {
      app.status = "exited";
      app.exitCode = code;
      if (app.frontend && state.stage === "ready") {
        setStage("failed", `The app's ${name} process stopped (exit code ${code}). See the log for details.`, { error: "app exited" });
      } else record("status", { status: publicState() });
    }
  });
  return { child, tail };
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }
}

function listeningPorts() {
  const ports = new Set();
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n").slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 4 || parts[3] !== "0A") continue;
      const port = parseInt(parts[1].split(":").pop(), 16);
      if (port) ports.add(port);
    }
  }
  return ports;
}

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net_createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, "0.0.0.0");
  });
}
function net_createServer() {
  return require("node:net").createServer();
}
async function pickPort(preferred) {
  const used = listeningPorts();
  const start = PORT_BASE || preferred;
  for (let p = start; p < start + 200; p++) {
    if (used.has(p)) continue;
    if (await portFree(p)) return p;
  }
  return preferred;
}

function httpProbe(port, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/", method: "GET", timeout: timeoutMs, headers: { accept: "text/html" } }, (res) => {
      const type = String(res.headers["content-type"] || "");
      res.resume();
      resolve({ status: res.statusCode || 0, html: type.includes("text/html") });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
    req.end();
  });
}

function binPath(dir, name) {
  let d = dir;
  for (;;) {
    const p = path.join(d, "node_modules", ".bin", name);
    if (exists(p)) return p;
    if (d === WORK || d === path.dirname(d)) break;
    d = path.dirname(d);
  }
  return null;
}

function packageVersion(dir, name) {
  try {
    const p = require.resolve(name + "/package.json", { paths: [dir] });
    return JSON.parse(fs.readFileSync(p, "utf8")).version || "";
  } catch {
    return "";
  }
}

// ── 1. Get the code ───────────────────────────────────────────────────────────
async function getCode() {
  await fsp.mkdir(WORK, { recursive: true });
  if (SOURCE_DIR) {
    await fsp.cp(SOURCE_DIR, WORK, {
      recursive: true,
      filter: (src) => !/[\\/](node_modules|\.git|\.next|\.codeautopsy)([\\/]|$)/.test(src.slice(SOURCE_DIR.length)),
    });
    return;
  }
  if (!TARBALL) throw new Error("No repository given (CA_REPO_TARBALL_URL).");
  const headers = { "user-agent": "CodeAutopsy-Live", accept: "application/vnd.github+json" };
  if (githubToken) headers.authorization = `Bearer ${githubToken}`;
  const res = await fetch(TARBALL, { headers, redirect: "follow" });
  githubToken = "";
  if (!res.ok || !res.body) throw new Error(`Downloading the repository failed (HTTP ${res.status}).`);
  const tar = spawn("tar", ["-xzf", "-", "--strip-components=1", "-C", WORK], { stdio: ["pipe", "ignore", "pipe"] });
  let bytes = 0;
  let tarErr = "";
  tar.stderr.on("data", (d) => (tarErr += d));
  const body = Readable.fromWeb(res.body);
  await new Promise((resolve, reject) => {
    body.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > 300 * 1024 * 1024) {
        body.destroy(new Error("The repository archive is larger than 300 MB."));
        tar.kill();
      }
    });
    body.on("error", reject);
    tar.on("close", (code) => (code === 0 ? resolve() : reject(new Error("Could not unpack the repository. " + tarErr.slice(0, 300)))));
    body.pipe(tar.stdin);
  });
  log(`Downloaded ${(bytes / 1024 / 1024).toFixed(1)} MB`);
}

// ── 2. Work out what to run ───────────────────────────────────────────────────
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "dist", "build", "out", "coverage", ".turbo", ".vercel", ".codeautopsy", "vendor", ".cache"]);
const SIDE_PACKAGE = /(^|\/)(examples?|demos?|docs?|documentation|tests?|e2e|cypress|playwright|playground|fixtures?|templates?|benchmarks?|storybook)(\/|$)/i;
const SERVER_DEPS = ["express", "fastify", "koa", "hono", "@nestjs/core", "@hapi/hapi", "restify", "polka", "@trpc/server", "apollo-server", "@apollo/server", "socket.io", "elysia"];

async function findPackages(root) {
  const out = [];
  async function walk(dir, depth) {
    const pkgPath = path.join(dir, "package.json");
    if (exists(pkgPath)) {
      const pkg = await readJson(pkgPath);
      if (pkg) out.push({ dir, rel: path.relative(root, dir).split(path.sep).join("/"), pkg });
    }
    if (depth >= 3) return;
    let entries = [];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) await walk(path.join(dir, e.name), depth + 1);
    }
  }
  await walk(root, 0);
  return out;
}

function classify(p) {
  const d = deps(p.pkg);
  const scripts = (p.pkg && p.pkg.scripts) || {};
  if (d.next) return "next";
  if (d["react-scripts"]) return "cra";
  if (d.vite && ["vite.config.ts", "vite.config.js", "vite.config.mjs", "vite.config.mts", "vite.config.cjs", "vite.config.cts"].some((f) => exists(path.join(p.dir, f)))) return "vite";
  if (d.vite && /\bvite\b/.test(scripts.dev || scripts.start || "")) return "vite";
  if (SERVER_DEPS.some((n) => d[n]) && (scripts.dev || scripts.start || p.pkg.main)) return "node-server";
  return null;
}

function detectPackageManager(dir, pkg) {
  const field = (pkg && pkg.packageManager) || "";
  if (field.startsWith("pnpm")) return "pnpm";
  if (field.startsWith("yarn")) return "yarn";
  if (field.startsWith("bun")) return "bun";
  if (exists(path.join(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (exists(path.join(dir, "yarn.lock"))) return "yarn";
  if (exists(path.join(dir, "bun.lockb")) || exists(path.join(dir, "bun.lock"))) return "bun";
  return "npm";
}

function rank(p) {
  let score = 0;
  if (SIDE_PACKAGE.test(p.rel)) score += 100;
  if (p.rel === "") score -= 5;
  if (/(^|\/)(web|client|frontend|app|site|www|ui|dashboard)$/.test(p.rel)) score -= 3;
  score += p.rel.split("/").length;
  return score;
}

async function makePlan() {
  const pkgs = await findPackages(WORK);
  if (!pkgs.length) throw new Error("No package.json found. Live X-ray currently runs JavaScript / TypeScript web apps.");
  const rootPkg = pkgs.find((p) => p.rel === "") || null;
  const pm = detectPackageManager(WORK, rootPkg && rootPkg.pkg);
  const workspaces = !!(rootPkg && (rootPkg.pkg.workspaces || exists(path.join(WORK, "pnpm-workspace.yaml"))));
  for (const p of pkgs) p.kind = classify(p);

  const frontends = pkgs.filter((p) => p.kind === "next" || p.kind === "vite" || p.kind === "cra").sort((a, b) => rank(a) - rank(b));
  const frontend = frontends[0] || null;
  const backends = pkgs
    .filter((p) => p.kind === "node-server" && p !== frontend && !SIDE_PACKAGE.test(p.rel))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 2);

  let generic = null;
  if (!frontend && !backends.length) {
    const scripts = (rootPkg && rootPkg.pkg.scripts) || {};
    if (scripts.dev || scripts.start) generic = rootPkg;
    else throw new Error("Couldn't find an app to start (no Next.js, Vite, Create React App or Node server, and no dev/start script).");
  }

  const installDirs = [];
  const addInstall = (dir) => {
    if (dir && !installDirs.includes(dir)) installDirs.push(dir);
  };
  if (workspaces || (rootPkg && Object.keys(deps(rootPkg.pkg)).length)) addInstall(WORK);
  if (!workspaces) {
    if (frontend) addInstall(frontend.dir);
    for (const b of backends) addInstall(b.dir);
    if (generic) addInstall(generic.dir);
  }
  return { pm, workspaces, rootPkg, frontend, backends, generic, installDirs: installDirs.slice(0, 4), packages: pkgs };
}

// ── 3. Install ────────────────────────────────────────────────────────────────
function installEnv() {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (k.startsWith("CA_")) delete e[k];
  return {
    ...e,
    CI: "1",
    HUSKY: "0",
    ADBLOCK: "1",
    DISABLE_OPENCOLLECTIVE: "1",
    PUPPETEER_SKIP_DOWNLOAD: "1",
    PUPPETEER_SKIP_CHROMIUM_DOWNLOAD: "1",
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
    CYPRESS_INSTALL_BINARY: "0",
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
    COREPACK_ENABLE_STRICT: "0",
    YARN_ENABLE_IMMUTABLE_INSTALLS: "false",
    NEXT_TELEMETRY_DISABLED: "1",
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
    NODE_OPTIONS: "",
  };
}

async function installIn(dir, pm) {
  const label = "install" + (dir === WORK ? "" : ":" + path.relative(WORK, dir));
  const e = installEnv();
  const opts = { cwd: dir, env: e, label, timeoutMs: INSTALL_TIMEOUT_MS };
  let r;
  if (pm === "pnpm") {
    r = await run("corepack", ["pnpm", "install", "--no-frozen-lockfile"], opts);
    if (r.code !== 0) r = await run("npx", ["-y", "pnpm@9", "install", "--no-frozen-lockfile"], opts);
  } else if (pm === "yarn") {
    r = await run("corepack", ["yarn", "install"], opts);
    if (r.code !== 0) r = await run("npx", ["-y", "yarn@1", "install", "--non-interactive", "--ignore-engines"], opts);
  } else if (pm === "bun") {
    r = await run("npx", ["-y", "bun", "install"], opts);
    if (r.code !== 0) r = await run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], opts);
  } else {
    r = await run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], opts);
    if (r.code !== 0) {
      log("Retrying with --legacy-peer-deps", label);
      r = await run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error", "--legacy-peer-deps"], opts);
    }
  }
  if (r.code !== 0) throw new Error(`Installing dependencies failed in ${path.relative(WORK, dir) || "the repo root"}: ${r.tail.slice(-3).join(" | ").slice(0, 400)}`);
}

async function afterInstall(plan) {
  // Prisma clients have to be generated before the app can import them.
  for (const p of plan.packages) {
    const d = deps(p.pkg);
    if ((d.prisma || d["@prisma/client"]) && exists(path.join(p.dir, "prisma", "schema.prisma"))) {
      const bin = binPath(p.dir, "prisma");
      if (bin) await run(bin, ["generate"], { cwd: p.dir, env: installEnv(), label: "prisma", timeoutMs: 120000 });
    }
  }
  // Fill in .env files from the examples the repo ships with.
  const EXAMPLES = [".env.example", ".env.sample", ".env.local.example", ".env.template", ".env.dist", ".env.development.example"];
  const dirs = new Set([WORK, ...[plan.frontend, ...plan.backends, plan.generic].filter(Boolean).map((p) => p.dir)]);
  for (const dir of dirs) {
    if ([".env", ".env.local", ".env.development", ".env.development.local"].some((f) => exists(path.join(dir, f)))) continue;
    const example = EXAMPLES.find((f) => exists(path.join(dir, f)));
    if (example) {
      await fsp.copyFile(path.join(dir, example), path.join(dir, ".env"));
      note(`Created .env from ${path.relative(WORK, path.join(dir, example))} (placeholder values, so features needing real keys may fail).`);
    }
  }
}

// ── 4. Instrument ─────────────────────────────────────────────────────────────
function runtimeSource(svc) {
  const cfg = { parentOrigin: PARENT_ORIGIN || null, hostPattern: HOST_PATTERN || null, https: PUBLIC_HTTPS, svc };
  const rt = fs.readFileSync(path.join(HERE, "rt.js"), "utf8");
  return rt.replace(/\/\*CA_CONFIG\*\/[\s\S]*?\/\*CA_CONFIG_END\*\//, JSON.stringify(cfg));
}

async function writeRuntime(dir, svc) {
  await fsp.mkdir(path.join(dir, ".codeautopsy"), { recursive: true });
  const file = path.join(dir, ".codeautopsy", "rt.js");
  await fsp.writeFile(file, runtimeSource(svc));
  return file;
}

async function wrapViteConfig(app, port) {
  const names = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cts", "vite.config.cjs"];
  const found = names.find((n) => exists(path.join(app.dir, n)));
  const opts = {
    repoRoot: WORK,
    runtimeFile: app.runtimeFile,
    transformPath: path.join(HERE, "transform.cjs"),
    port,
    publicHttps: ON_E2B && PUBLIC_HTTPS,
  };
  const pluginPath = path.join(HERE, "vite-plugin.mjs");
  let userImport = "const userConfig = {};";
  let target = path.join(app.dir, "vite.config.mjs");
  if (found) {
    const ext = path.extname(found);
    const userName = "vite.config.ca-user" + ext;
    await fsp.rename(path.join(app.dir, found), path.join(app.dir, userName));
    userImport = `import * as userMod from "./${userName}";\nconst userConfig = userMod.default ?? userMod;`;
    target = path.join(app.dir, found);
  }
  await fsp.writeFile(
    target,
    `// Written by CodeAutopsy Live: loads the original config and adds tracing.\n${userImport}\nimport ca from ${JSON.stringify(pluginPath)};\nexport default async (env) => {\n  const cfg = typeof userConfig === "function" ? await userConfig(env) : await userConfig;\n  return ca.wrap(cfg || {}, ${JSON.stringify(opts)});\n};\n`,
  );
}

async function wrapNextConfig(app, nextMajor) {
  const transform = require(path.join(HERE, "transform.cjs"));
  const opts = {
    repoRoot: WORK,
    runtimeFile: app.runtimeFile,
    transformPath: path.join(HERE, "transform.cjs"),
    loaderPath: path.join(HERE, "webpack-loader.cjs"),
    nextMajor,
  };
  const names = ["next.config.ts", "next.config.mts", "next.config.mjs", "next.config.js", "next.config.cjs"];
  const found = names.find((n) => exists(path.join(app.dir, n)));
  let userImport = "const userConfig = {};";
  if (found) {
    const src = path.join(app.dir, found);
    const ext = path.extname(found);
    let userName;
    if (ext === ".ts" || ext === ".mts") {
      const js = transform.stripTypes(await fsp.readFile(src, "utf8"), src);
      if (js === null) {
        note("next.config.ts uses TypeScript features that need compiling (like enums), so tracing is off for this app.");
        return false;
      }
      userName = "next.config.ca-user.mjs";
      await fsp.writeFile(path.join(app.dir, userName), js);
      await fsp.unlink(src);
    } else if (ext === ".mjs") {
      userName = "next.config.ca-user.mjs";
      await fsp.rename(src, path.join(app.dir, userName));
    } else {
      const isEsm = ext === ".js" && app.pkg.type === "module";
      userName = isEsm ? "next.config.ca-user.mjs" : "next.config.ca-user.cjs";
      await fsp.rename(src, path.join(app.dir, userName));
    }
    userImport = `import userConfig from "./${userName}";`;
  }
  await fsp.writeFile(
    path.join(app.dir, "next.config.mjs"),
    `// Written by CodeAutopsy Live: loads the original config and adds tracing.\n${userImport}\nimport ca from ${JSON.stringify(path.join(HERE, "next-wrap.cjs"))};\nexport default ca.withCodeAutopsy(userConfig, ${JSON.stringify(opts)});\n`,
  );
  return true;
}

// ── 5. Start ──────────────────────────────────────────────────────────────────
function appEnv(svc, extra) {
  const e = { ...process.env };
  delete e.CA_GITHUB_TOKEN;
  const preload = path.join(HERE, "node-preload.cjs");
  return {
    ...e,
    ...extra,
    CA_SERVICE: svc,
    CA_REPO_ROOT: WORK,
    CA_COLLECTOR_PORT: String(COLLECTOR_PORT),
    CA_TOKEN: TOKEN,
    NODE_OPTIONS: `${e.NODE_OPTIONS || ""} --require ${JSON.stringify(preload)}`.trim(),
    BROWSER: "none",
    NEXT_TELEMETRY_DISABLED: "1",
    FORCE_COLOR: "0",
    NODE_ENV: "development",
  };
}

function scriptCommand(pm, script) {
  if (pm === "pnpm") return ["corepack", ["pnpm", "run", script]];
  if (pm === "yarn") return ["corepack", ["yarn", "run", script]];
  if (pm === "bun") return ["npx", ["-y", "bun", "run", script]];
  return ["npm", ["run", script]];
}

async function startApps(plan) {
  const started = [];
  // Backends first, so the frontend can pick a free port that doesn't clash.
  for (const b of plan.backends) {
    const scripts = b.pkg.scripts || {};
    const script = scripts.dev ? "dev" : scripts.start ? "start" : null;
    const name = "api" + (plan.backends.length > 1 ? ":" + path.basename(b.dir) : "");
    let cmd;
    if (script) cmd = scriptCommand(plan.pm, script);
    else if (b.pkg.main) cmd = ["node", [b.pkg.main]];
    else continue;
    const before = listeningPorts();
    const proc = startProcess(name, cmd[0], cmd[1], { cwd: b.dir, env: appEnv(name, {}) });
    const app = { name, kind: "node-server", rel: b.rel, command: [cmd[0], ...cmd[1]].join(" "), status: "starting", proc, before };
    state.apps.push(app);
    started.push(app);
  }
  if (plan.backends.length) {
    // Give servers a moment to bind their ports.
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      const ports = listeningPorts();
      let all = true;
      for (const app of started) {
        const fresh = [...ports].filter((p) => !app.before.has(p) && p !== COLLECTOR_PORT);
        if (fresh.length) {
          app.port = app.port || fresh[0];
          app.status = "running";
        } else all = false;
      }
      if (all) break;
    }
    record("status", { status: publicState() });
  }

  const fe = plan.frontend;
  if (fe) {
    const scripts = fe.pkg.scripts || {};
    let cmd;
    let port;
    const extra = {};
    if (fe.kind === "next") {
      port = await pickPort(3000);
      const major = parseInt(packageVersion(fe.dir, "next").split(".")[0], 10) || 0;
      const traced = await wrapNextConfig(fe, major);
      const bin = binPath(fe.dir, "next");
      const args = ["dev", "-H", "0.0.0.0", "-p", String(port)];
      if (major >= 16) args.push("--webpack");
      cmd = bin ? [bin, args] : ["npx", ["--no-install", "next", ...args]];
      if (!traced) state.notes.push("Running without browser tracing for this Next.js app.");
    } else if (fe.kind === "vite") {
      port = await pickPort(5173);
      await wrapViteConfig(fe, port);
      const bin = binPath(fe.dir, "vite");
      const devScript = scripts.dev || "";
      if (bin && (/^\s*vite(\s|$)/.test(devScript) || !devScript)) cmd = [bin, ["--host", "0.0.0.0", "--port", String(port), "--strictPort"]];
      else cmd = scriptCommand(plan.pm, scripts.dev ? "dev" : "start");
      extra.PORT = String(port);
    } else {
      port = await pickPort(3000);
      Object.assign(extra, { PORT: String(port), HOST: "0.0.0.0", DANGEROUSLY_DISABLE_HOST_CHECK: "true" });
      if (ON_E2B) extra.WDS_SOCKET_PORT = "443";
      cmd = scriptCommand(plan.pm, scripts.start ? "start" : "dev");
      note("Create React App can't load extra build plugins, so only server-side calls are traced for this app.");
    }
    const proc = startProcess("web", cmd[0], cmd[1], { cwd: fe.dir, env: appEnv("web", extra) });
    const app = { name: "web", kind: fe.kind, rel: fe.rel, command: [path.basename(cmd[0]), ...cmd[1]].join(" "), status: "starting", proc, port, frontend: true };
    state.apps.push(app);
    return app;
  }

  // No frontend: show the first backend, or run the root dev/start script.
  if (started.length) {
    const first = started.find((a) => a.port) || started[0];
    first.frontend = true;
    return first;
  }
  const g = plan.generic;
  const scripts = g.pkg.scripts || {};
  const port = await pickPort(3000);
  const cmd = scriptCommand(plan.pm, scripts.dev ? "dev" : "start");
  const before = listeningPorts();
  const proc = startProcess("web", cmd[0], cmd[1], { cwd: g.dir, env: appEnv("web", { PORT: String(port), HOST: "0.0.0.0" }) });
  const app = { name: "web", kind: "script", rel: g.rel, command: [cmd[0], ...cmd[1]].join(" "), status: "starting", proc, before, frontend: true };
  state.apps.push(app);
  return app;
}

async function waitForFrontend(app) {
  const deadline = Date.now() + START_TIMEOUT_MS;
  // Find the port (known for Next/Vite/CRA; detected for scripts).
  while (!app.port && Date.now() < deadline) {
    if (app.proc.child.exitCode !== null) break;
    const fresh = [...listeningPorts()].filter((p) => !app.before.has(p) && p !== COLLECTOR_PORT);
    for (const p of fresh) {
      const probe = await httpProbe(p);
      if (probe && probe.html) {
        app.port = p;
        break;
      }
    }
    if (!app.port && fresh.length && Date.now() > deadline - START_TIMEOUT_MS / 2) app.port = fresh[0];
    await sleep(1000);
  }
  if (!app.port) throw new Error(`The app didn't start listening on a port. Last output: ${app.proc.tail.slice(-3).join(" | ").slice(0, 400)}`);

  setStage("starting", `Waiting for the app on port ${app.port} (the first page compile can take a minute)`);
  while (Date.now() < deadline) {
    if (app.proc.child.exitCode !== null) {
      throw new Error(`The app stopped while starting (exit code ${app.proc.child.exitCode}). Last output: ${app.proc.tail.slice(-4).join(" | ").slice(0, 500)}`);
    }
    if (listeningPorts().has(app.port)) {
      const probe = await httpProbe(app.port, 120000);
      if (probe) {
        app.status = "running";
        if (probe.status >= 500) note(`The first page load returned HTTP ${probe.status}. The app may need environment variables it doesn't have here.`);
        return app;
      }
    }
    await sleep(1000);
  }
  throw new Error("The app took too long to start.");
}

function previewUrl(port) {
  if (!HOST_PATTERN) return `http://localhost:${port}`;
  const host = HOST_PATTERN.replace("{port}", String(port));
  return `${PUBLIC_HTTPS && ON_E2B ? "https" : "http"}://${host}`;
}

// ── Main ──────────────────────────────────────────────────────────────────────
let stopping = false;
function shutdown(reason) {
  if (stopping) return;
  stopping = true;
  if (state.stage !== "failed") setStage("stopped", reason || "Stopped");
  for (const c of children) killTree(c);
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on("SIGTERM", () => shutdown("Stopped"));
process.on("SIGINT", () => shutdown("Stopped"));
setTimeout(() => shutdown("Time limit reached"), MAX_RUNTIME_MS).unref();

async function main() {
  await new Promise((resolve) => server.listen(COLLECTOR_PORT, "0.0.0.0", resolve));
  log(`Collector listening on ${COLLECTOR_PORT}`);
  try {
    setStage("downloading", "Downloading the repository");
    await getCode();

    setStage("detecting", "Reading package.json files");
    const plan = await makePlan();
    state.packageManager = plan.pm;
    const what = [plan.frontend && `${plan.frontend.kind} app in ${plan.frontend.rel || "the repo root"}`, ...plan.backends.map((b) => `Node server in ${b.rel || "the repo root"}`)].filter(Boolean);
    log(`Plan: ${what.join(", ") || "run the root dev/start script"} (package manager: ${plan.pm})`);

    setStage("installing", `Installing dependencies with ${plan.pm}`);
    for (const dir of plan.installDirs) await installIn(dir, plan.pm);
    await afterInstall(plan);

    setStage("instrumenting", "Adding tracing to the app");
    await writeRuntime(WORK, "web");
    if (plan.frontend) plan.frontend.runtimeFile = await writeRuntime(plan.frontend.dir, "web");

    setStage("starting", "Starting the app");
    const fe = await startApps(plan);
    await waitForFrontend(fe);
    state.frontend = { port: fe.port, url: previewUrl(fe.port), kind: fe.kind, rel: fe.rel };
    setStage("ready", "The app is running. Use it in the window and watch the calls.", { readyAt: Date.now() });
  } catch (err) {
    setStage("failed", err && err.message ? err.message : String(err), { error: err && err.message ? err.message : String(err) });
  }
}

main();
