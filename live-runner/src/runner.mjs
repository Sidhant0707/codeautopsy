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
  // Settings (environment variables) the code reads. Names and where they come from only, never values.
  env: { vars: [], canRestart: false, restarting: false, restarts: 0 },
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
    env: state.env,
  };
}
function log(line, src = "runner") {
  const text = redact(String(line).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")).slice(0, 2000);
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

// ── Settings given from the CodeAutopsy page ──────────────────────────────────
// Kept in memory only: passed to the app's processes, never written to disk, and
// hidden wherever they'd show up (logs, traced arguments and return values).
let userEnv = {};
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// Names the runner controls or that would change how the sandbox itself works.
const BLOCKED_ENV = /^(CA_\w*|NODE_OPTIONS|NODE_ENV|PATH|LD_\w*|DYLD_\w*|HOME|PWD|SHELL|USER|HOSTNAME|PORT|HOST|BROWSER|npm_\w*)$/;
const MASK = "••••••";

/**
 * Replaces every value the user gave, and any run of 24+ characters from its
 * start (traced strings are cut at 160 characters), with a mask.
 * `escape` turns a value into the form it has inside the text (e.g. JSON).
 */
function redactWith(text, escape) {
  const values = Object.values(userEnv).filter((v) => v.length >= 6);
  if (!values.length || !text) return text;
  for (const raw of values) {
    const v = escape ? escape(raw) : raw;
    const head = v.slice(0, Math.min(v.length, 24));
    let from = 0;
    for (;;) {
      const i = text.indexOf(head, from);
      if (i === -1) break;
      let end = i + head.length;
      while (end < text.length && end - i < v.length && text[end] === v[end - i]) end++;
      text = text.slice(0, i) + MASK + text.slice(end);
      from = i + MASK.length;
    }
  }
  return text;
}
function redact(text) {
  return redactWith(text, null);
}
const jsonEscape = (v) => JSON.stringify(v).slice(1, -1);

/** Checks settings sent by the page: { NAME: "value" }. Empty values are dropped. */
function parseUserEnv(vars) {
  if (!vars || typeof vars !== "object" || Array.isArray(vars)) return { error: "Expected { vars: { NAME: value } }." };
  const out = {};
  let count = 0;
  for (const [name, value] of Object.entries(vars)) {
    if (!ENV_NAME.test(name)) return { error: `"${String(name).slice(0, 40)}" isn't a valid setting name.` };
    if (BLOCKED_ENV.test(name)) return { error: `${name} is set by the sandbox itself, so it can't be changed here.` };
    if (typeof value !== "string") return { error: `The value of ${name} must be text.` };
    const v = value.replace(/\r/g, "");
    if (!v) continue;
    if (v.length > 16384) return { error: `The value of ${name} is too long.` };
    if (++count > 200) return { error: "Too many settings (the limit is 200)." };
    out[name] = v;
  }
  return { vars: out };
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
      const body = JSON.parse(redactWith(await readBody(req), jsonEscape));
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

  if (url.pathname === "/env" && req.method === "POST") {
    let body;
    try {
      body = JSON.parse(await readBody(req, 512 * 1024));
    } catch {
      return sendJson(res, 400, { error: "bad request" });
    }
    const parsed = parseUserEnv(body && body.vars);
    if (parsed.error) return sendJson(res, 400, { error: parsed.error });
    userEnv = parsed.vars;
    refreshEnvStatus();
    const restarting = requestLaunch(true);
    log(`Settings updated: ${Object.keys(userEnv).length} given${restarting ? ", restarting the app" : ", used when the app starts"}`);
    return sendJson(res, 200, { ok: true, names: Object.keys(userEnv), restarting });
  }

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
  // The caller sets handle.app; the exit handler uses it rather than looking the
  // app up by name, so a process stopped for a restart never touches its replacement.
  const handle = { child, tail, app: null };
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
    const app = handle.app;
    if (app && !app.stopping) {
      app.status = "exited";
      app.exitCode = code;
      if (app.frontend && state.stage === "ready") {
        setStage("failed", `The app's ${name} process stopped (exit code ${code}). See the log for details.`, { error: "app exited" });
      } else record("status", { status: publicState() });
    }
  });
  return handle;
}

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

function killTree(child) {
  if (!child || hasExited(child)) return;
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
/** The port the app had before a restart, once the old process has let go of it. */
async function reusePort(previous, preferred) {
  if (previous) {
    for (let i = 0; i < 20; i++) {
      if (!listeningPorts().has(previous) && (await portFree(previous))) return previous;
      await sleep(250);
    }
  }
  return pickPort(preferred);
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
  // A Next.js app has routes. A monorepo root often lists `next` only to share it
  // with the apps in its folders, and `next dev` there exits with "no pages or app directory".
  if (d.next) return ["app", "pages", "src/app", "src/pages"].some((r) => exists(path.join(p.dir, r))) ? "next" : null;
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
  // A workspace install at the root covers its members only. An app outside the
  // workspace (its own lockfile, or a folder the workspace doesn't list) installs on its own.
  const globs = workspaces ? await workspaceGlobs(rootPkg) : [];
  for (const p of [frontend, ...backends, generic]) {
    if (p && !(workspaces && inWorkspace(p.rel, globs))) addInstall(p.dir);
  }
  return { pm, workspaces, rootPkg, frontend, backends, generic, installDirs: installDirs.slice(0, 4), packages: pkgs };
}

/** The package globs a workspace root lists (package.json "workspaces" and pnpm-workspace.yaml). */
async function workspaceGlobs(rootPkg) {
  const globs = [];
  const ws = rootPkg && rootPkg.pkg.workspaces;
  if (Array.isArray(ws)) globs.push(...ws);
  else if (ws && Array.isArray(ws.packages)) globs.push(...ws.packages);
  try {
    const yaml = await fsp.readFile(path.join(WORK, "pnpm-workspace.yaml"), "utf8");
    let inPackages = false;
    for (const line of yaml.split(/\r?\n/)) {
      if (/^packages\s*:/.test(line)) inPackages = true;
      else if (/^\S/.test(line)) inPackages = false;
      else if (inPackages) {
        const m = /^\s*-\s*["']?([^"'#]+?)["']?\s*(#.*)?$/.exec(line);
        if (m) globs.push(m[1]);
      }
    }
  } catch {
    /* no pnpm-workspace.yaml */
  }
  return globs.filter((g) => typeof g === "string");
}

function inWorkspace(rel, globs) {
  if (rel === "") return true;
  let member = false;
  for (const g of globs) {
    const neg = g.startsWith("!");
    const pat = (neg ? g.slice(1) : g).replace(/^\.\//, "").replace(/\/+$/, "");
    const re = new RegExp(
      "^" +
        pat
          .split("/")
          .map((seg) => (seg === "**" ? ".*" : seg.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")))
          .join("/") +
        "$",
    );
    if (re.test(rel)) member = !neg;
  }
  return member;
}

// ── 3. Install ────────────────────────────────────────────────────────────────
/**
 * Runs the repo on a newer Node.js when it needs one (devEngines, .nvmrc,
 * .node-version or engines), e.g. a repo that needs Node 24, where npm refuses to
 * install on Node 22. Never an older one (see pickNodeMajor). The version comes
 * from the npm registry's "node" package and goes first on PATH, so npm, the
 * package managers and the apps all use it.
 */
async function useRequestedNode(plan) {
  let nv;
  try {
    nv = require(path.join(HERE, "node-version.cjs"));
  } catch {
    return;
  }
  let req = null;
  for (const dir of [WORK, plan.frontend && plan.frontend.dir]) if (dir && !req) req = nv.requestedNode(dir);
  if (!req) return;
  const current = process.versions.node;
  const major = nv.pickNodeMajor(req.range, current);
  if (!major) {
    if (!nv.satisfies(current, req.range)) log(`The repo asks for Node ${req.range} (${req.from}); running it on Node ${current}.`);
    return;
  }
  const home = path.join(os.homedir(), ".codeautopsy-node", String(major));
  const bin = path.join(home, "node_modules", ".bin");
  if (!exists(path.join(bin, "node"))) {
    setStage("installing", `Getting Node ${major}, which the repo asks for`);
    const r = await run("npm", ["install", "--no-save", "--no-audit", "--no-fund", "--loglevel=error", "--prefix", home, `node@${major}`], {
      cwd: WORK,
      env: installEnv(),
      label: "node",
      timeoutMs: 180000,
    });
    if (r.code !== 0 || !exists(path.join(bin, "node"))) {
      note(`Couldn't get Node ${major}, which the repo asks for (${req.from}), so it runs on Node ${current}.`);
      return;
    }
  }
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH || ""}`;
  note(`Running on Node ${major}, as the repo asks (${req.range} in ${req.from}).`);
}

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
    if (!(d.prisma || d["@prisma/client"])) continue;
    // Where the schema is: package.json "prisma.schema", or the usual places (a folder for multi-file schemas).
    const configured = p.pkg.prisma && typeof p.pkg.prisma.schema === "string" ? p.pkg.prisma.schema : null;
    const schema = [configured, "prisma/schema.prisma", "prisma/schema", "src/prisma/schema.prisma", "schema.prisma"].find((f) => f && exists(path.join(p.dir, f)));
    if (schema) {
      const bin = binPath(p.dir, "prisma");
      if (!bin) continue;
      const r = await run(bin, ["generate", "--schema", schema], { cwd: p.dir, env: installEnv(), label: "prisma", timeoutMs: 120000 });
      if (r.code !== 0) {
        const why = r.tail.find((l) => /error/i.test(l)) || r.tail[r.tail.length - 1] || "";
        note(`"prisma generate" failed, so the app's database client won't load: ${why.trim().slice(0, 240)}`);
      }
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

// ── Settings the code reads ───────────────────────────────────────────────────
// Read from the source once, before installing, so people can fill them in while
// dependencies install. Only names and where they're used are reported.
const ENV_FILES = [".env", ".env.local", ".env.development", ".env.development.local"];
const ENV_EXAMPLES = [".env.example", ".env.sample", ".env.local.example", ".env.template", ".env.dist", ".env.development.example"];
// Set by the platform, the framework or the sandbox: never worth asking for.
const ENV_IGNORE = /^(NODE_ENV|NODE_OPTIONS|NODE_DEBUG|PORT|HOST|HOSTNAME|CI|TZ|HOME|PWD|PATH|SHELL|USER|LANG|TERM|DEBUG|MODE|DEV|PROD|SSR|BASE_URL|BROWSER|FORCE_COLOR|NO_COLOR|ANALYZE|TURBOPACK|NEXT_RUNTIME|NEXT_PHASE|NEXT_TELEMETRY_DISABLED|NEXT_DEPLOYMENT_ID|JEST_WORKER_ID|VITEST\w*|npm_\w*|__\w*|VERCEL\w*|NEXT_PUBLIC_VERCEL\w*|CA_\w*|RAILWAY\w*|RENDER|NETLIFY\w*|CF_PAGES\w*|GITHUB_ACTIONS)$/;
const PUBLIC_ENV = /^(NEXT_PUBLIC_|VITE_|REACT_APP_|PUBLIC_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_)/;
const SCAN_EXT = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/;
const SCAN_SKIP_FILE = /\.(test|spec|stories|story|d)\.[cm]?[jt]sx?$/;
const SCAN_SKIP_DIR = /^(__tests__|__mocks__|tests?|e2e|cypress|playwright|fixtures?|\.storybook|storybook-static)$/;
const ENV_READ = /(?:process\.env|import\.meta\.env)(?:\.([A-Za-z_]\w*)|\[\s*["'`]([A-Za-z_]\w*)["'`]\s*\])/g;
const ENV_DESTRUCTURE = /\{([^{}]{1,600})\}\s*=\s*(?:process\.env|import\.meta\.env)\b/g;
const envScan = { names: new Map(), repo: new Set(), example: new Set() };

function envNamesInFile(text) {
  const names = new Set();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(line);
    if (m && m[2].trim().replace(/^["']|["']$/g, "")) names.add(m[1]);
  }
  return names;
}
function envNamesListed(text) {
  const names = new Set();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/.exec(line);
    if (m) names.add(m[1]);
  }
  return names;
}

async function scanEnv(plan) {
  let scanTransform = null;
  try {
    scanTransform = require(path.join(HERE, "transform.cjs"));
  } catch {
    /* development checkout without a build: scan raw text */
  }
  const found = envScan.names;
  const add = (name, rel, line) => {
    if (!name || ENV_IGNORE.test(name)) return;
    let entry = found.get(name);
    if (!entry) {
      if (found.size >= 150) return;
      entry = { uses: [] };
      found.set(name, entry);
    }
    if (rel && entry.uses.length < 3) entry.uses.push(rel + ":" + line);
  };
  let files = 0;
  async function walk(dir, depth) {
    let entries = [];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files >= 4000) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 8 && !SKIP_DIRS.has(e.name) && !e.name.startsWith(".") && !SCAN_SKIP_DIR.test(e.name)) await walk(full, depth + 1);
        continue;
      }
      if (!e.isFile() || !SCAN_EXT.test(e.name) || SCAN_SKIP_FILE.test(e.name)) continue;
      files++;
      let text;
      try {
        const st = await fsp.stat(full);
        if (st.size > 400 * 1024) continue;
        text = await fsp.readFile(full, "utf8");
      } catch {
        continue;
      }
      if (!text.includes("env")) continue;
      // Only real reads count: not ones in comments, strings or docs.
      const code = scanTransform && scanTransform.codeOnly;
      if (code) {
        try {
          text = code(text, e.name);
        } catch {
          /* scan the file as it is */
        }
      }
      const rel = path.relative(WORK, full).split(path.sep).join("/");
      const lineAt = (index) => text.slice(0, index).split("\n").length;
      for (const m of text.matchAll(ENV_READ)) add(m[1] || m[2], rel, lineAt(m.index));
      for (const m of text.matchAll(ENV_DESTRUCTURE)) {
        const line = lineAt(m.index);
        for (const part of m[1].split(",")) {
          const key = /^\s*(?:\.\.\.)?\s*([A-Za-z_]\w*)/.exec(part);
          if (key && !part.includes("...")) add(key[1], rel, line);
        }
      }
    }
  }
  await walk(WORK, 0);

  // .env files in the repo hold real values; example files are copied in as placeholders.
  const dirs = new Set([WORK, ...[plan.frontend, ...plan.backends, plan.generic].filter(Boolean).map((p) => p.dir)]);
  for (const dir of dirs) {
    let hasEnvFile = false;
    for (const f of ENV_FILES) {
      if (!exists(path.join(dir, f))) continue;
      hasEnvFile = true;
      try {
        for (const n of envNamesInFile(await fsp.readFile(path.join(dir, f), "utf8"))) envScan.repo.add(n);
      } catch {
        /* unreadable */
      }
    }
    const example = ENV_EXAMPLES.find((f) => exists(path.join(dir, f)));
    if (!example) continue;
    try {
      const names = envNamesListed(await fsp.readFile(path.join(dir, example), "utf8"));
      for (const n of names) {
        if (!hasEnvFile) envScan.example.add(n);
        add(n, "", 0);
      }
    } catch {
      /* unreadable */
    }
  }
  refreshEnvStatus();
  const missing = state.env.vars.filter((v) => v.status === "missing" || v.status === "example").length;
  log(`Scanned ${files} files: the code reads ${found.size} settings${missing ? `, ${missing} without a real value here` : ""}`);
}

const ENV_ORDER = { missing: 0, example: 1, provided: 2, repo: 3 };
/** Where each setting's value comes from in the sandbox. Never includes values. */
function refreshEnvStatus() {
  const vars = [];
  const names = new Set([...envScan.names.keys(), ...Object.keys(userEnv)]);
  for (const name of names) {
    const status = userEnv[name] !== undefined ? "provided" : envScan.repo.has(name) ? "repo" : envScan.example.has(name) ? "example" : "missing";
    vars.push({ name, status, uses: (envScan.names.get(name) || { uses: [] }).uses, public: PUBLIC_ENV.test(name) });
  }
  vars.sort((a, b) => ENV_ORDER[a.status] - ENV_ORDER[b.status] || a.name.localeCompare(b.name));
  state.env = { ...state.env, vars };
  record("status", { status: publicState() });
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
  // On a restart the user's config was already moved aside: only the port changes.
  const found = app.viteWrap ? null : names.find((n) => exists(path.join(app.dir, n)));
  const opts = {
    repoRoot: WORK,
    runtimeFile: app.runtimeFile,
    transformPath: path.join(HERE, "transform.cjs"),
    port,
    publicHttps: ON_E2B && PUBLIC_HTTPS,
  };
  const pluginPath = path.join(HERE, "vite-plugin.mjs");
  let userImport = app.viteWrap ? app.viteWrap.userImport : "const userConfig = {};";
  let target = app.viteWrap ? app.viteWrap.target : path.join(app.dir, "vite.config.mjs");
  if (found) {
    const ext = path.extname(found);
    const userName = "vite.config.ca-user" + ext;
    await fsp.rename(path.join(app.dir, found), path.join(app.dir, userName));
    userImport = `import * as userMod from "./${userName}";\nconst userConfig = userMod.default ?? userMod;`;
    target = path.join(app.dir, found);
  }
  app.viteWrap = { userImport, target };
  await fsp.writeFile(
    target,
    `// Written by CodeAutopsy Live: loads the original config and adds tracing.\n${userImport}\nimport ca from ${JSON.stringify(pluginPath)};\nexport default async (env) => {\n  const cfg = typeof userConfig === "function" ? await userConfig(env) : await userConfig;\n  return ca.wrap(cfg || {}, ${JSON.stringify(opts)});\n};\n`,
  );
}

async function wrapNextConfig(app, nextMajor) {
  const opts = {
    repoRoot: WORK,
    runtimeFile: app.runtimeFile,
    transformPath: path.join(HERE, "transform.cjs"),
    loaderPath: path.join(HERE, "webpack-loader.cjs"),
    nextMajor,
  };
  const names = ["next.config.ts", "next.config.mts", "next.config.mjs", "next.config.js", "next.config.cjs"];
  const found = names.find((n) => exists(path.join(app.dir, n)));
  const wrapPath = JSON.stringify(path.join(HERE, "next-wrap.cjs"));
  let userImport = "const userConfig = {};";
  if (found) {
    const src = path.join(app.dir, found);
    const ext = path.extname(found);
    let userName;
    if (ext === ".ts" || ext === ".mts") {
      // Keep a TypeScript config TypeScript, loaded the way Next.js loads it: Next compiles
      // next.config.ts and the files it imports ("./src/env" with no extension, enums, path
      // aliases). Turned into plain .mjs, those imports fail before the app starts.
      userName = "next.config.ca-user" + ext;
      await fsp.rename(src, path.join(app.dir, userName));
      await fsp.writeFile(
        path.join(app.dir, "next.config" + ext),
        `// Written by CodeAutopsy Live: loads the original config and adds tracing.\nimport userConfig from "./${userName}";\nimport ca from ${wrapPath};\nexport default ca.withCodeAutopsy(userConfig, ${JSON.stringify(opts)});\n`,
      );
      return true;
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
    `// Written by CodeAutopsy Live: loads the original config and adds tracing.\n${userImport}\nimport ca from ${wrapPath};\nexport default ca.withCodeAutopsy(userConfig, ${JSON.stringify(opts)});\n`,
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
    ...userEnv,
    ...extra,
    CA_SERVICE: svc,
    CA_REPO_ROOT: WORK,
    CA_COLLECTOR_PORT: String(COLLECTOR_PORT),
    CA_TOKEN: TOKEN,
    NODE_OPTIONS: [e.NODE_OPTIONS, extra && extra.NODE_OPTIONS, `--require ${JSON.stringify(preload)}`].filter(Boolean).join(" "),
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

/**
 * Whether this Next.js takes `next dev --webpack`: tracing is a webpack loader, and
 * Next 16 (and late 15.x canaries) start Turbopack unless told otherwise. Read from
 * the installed CLI, since a version number can't tell a canary that has the flag
 * from a 15.x that would reject it.
 */
function nextHasWebpackFlag(dir, major) {
  try {
    const pkg = require.resolve("next/package.json", { paths: [dir] });
    return fs.readFileSync(path.join(path.dirname(pkg), "dist", "bin", "next"), "utf8").includes("'--webpack'");
  } catch {
    return major >= 16;
  }
}

/**
 * Extra environment for an app in `dir`. Webpack 4 (Create React App 4 and older,
 * Vue CLI 4, older custom setups) hashes with MD4, which Node 17+ turns off, so it
 * crashes at once with ERR_OSSL_EVP_UNSUPPORTED unless OpenSSL's legacy provider is on.
 */
function runtimeExtra(dir) {
  const webpack = parseInt(packageVersion(dir, "webpack").split(".")[0], 10);
  return webpack && webpack < 5 ? { NODE_OPTIONS: "--openssl-legacy-provider" } : {};
}

async function startApps(plan) {
  const started = [];
  // Backends first, so the frontend can pick a free port that doesn't clash.
  for (const b of plan.backends) {
    const script = backendScript(b.pkg.scripts || {}, plan.frontend);
    const name = "api" + (plan.backends.length > 1 ? ":" + path.basename(b.dir) : "");
    let cmd;
    if (script) cmd = scriptCommand(plan.pm, script);
    else if (b.pkg.main) cmd = ["node", [b.pkg.main]];
    else continue;
    const before = listeningPorts();
    const proc = startProcess(name, cmd[0], cmd[1], { cwd: b.dir, env: appEnv(name, runtimeExtra(b.dir)) });
    const app = { name, kind: "node-server", rel: b.rel, command: [cmd[0], ...cmd[1]].join(" "), status: "starting", proc, before };
    proc.app = app;
    state.apps.push(app);
    started.push(app);
  }
  if (plan.backends.length) {
    // Give servers a moment to bind their ports. A port counts once it answers HTTP:
    // dev tools also open ports (the Node inspector on 9229, nodemon, Nx), and
    // another backend's port is never claimed twice.
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      let all = true;
      for (const app of started) {
        if (!app.port) {
          const claimed = new Set(started.map((a) => a.port).filter(Boolean));
          for (const p of freshPorts(app.before, claimed)) {
            if (await httpProbe(p, 1500)) {
              app.port = p;
              app.status = "running";
              break;
            }
          }
        }
        if (!app.port) all = false;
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
    const extra = runtimeExtra(fe.dir);
    if (fe.kind === "next") {
      port = await reusePort(fe.lastPort, 3000);
      const major = parseInt(packageVersion(fe.dir, "next").split(".")[0], 10) || 0;
      // Wrapped once; a restart reuses the wrapper.
      if (fe.nextTraced === undefined) {
        fe.nextTraced = await wrapNextConfig(fe, major);
        if (!fe.nextTraced) state.notes.push("Running without browser tracing for this Next.js app.");
      }
      const bin = binPath(fe.dir, "next");
      const args = ["dev", "-H", "0.0.0.0", "-p", String(port)];
      if (nextHasWebpackFlag(fe.dir, major)) args.push("--webpack");
      cmd = bin ? [bin, args] : ["npx", ["--no-install", "next", ...args]];
    } else if (fe.kind === "vite") {
      port = await reusePort(fe.lastPort, 5173);
      await wrapViteConfig(fe, port);
      const bin = binPath(fe.dir, "vite");
      const devScript = scripts.dev || "";
      if (bin && (/^\s*vite(\s|$)/.test(devScript) || !devScript)) cmd = [bin, ["--host", "0.0.0.0", "--port", String(port), "--strictPort"]];
      else cmd = scriptCommand(plan.pm, scripts.dev ? "dev" : "start");
      extra.PORT = String(port);
    } else {
      port = await reusePort(fe.lastPort, 3000);
      Object.assign(extra, { PORT: String(port), HOST: "0.0.0.0", DANGEROUSLY_DISABLE_HOST_CHECK: "true" });
      if (ON_E2B) extra.WDS_SOCKET_PORT = "443";
      cmd = scriptCommand(plan.pm, scripts.start ? "start" : "dev");
      if (!fe.craNoted) note("Create React App can't load extra build plugins, so only server-side calls are traced for this app.");
      fe.craNoted = true;
    }
    fe.lastPort = port;
    // Ports already in use, so a frontend that picks its own port can be found (see waitForFrontend).
    const before = listeningPorts();
    const proc = startProcess("web", cmd[0], cmd[1], { cwd: fe.dir, env: appEnv("web", extra) });
    const app = { name: "web", kind: fe.kind, rel: fe.rel, command: [path.basename(cmd[0]), ...cmd[1]].join(" "), status: "starting", proc, port, before, frontend: true };
    proc.app = app;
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
  const port = await reusePort(g.lastPort, 3000);
  g.lastPort = port;
  const cmd = scriptCommand(plan.pm, scripts.dev ? "dev" : "start");
  const before = listeningPorts();
  const proc = startProcess("web", cmd[0], cmd[1], { cwd: g.dir, env: appEnv("web", { ...runtimeExtra(g.dir), PORT: String(port), HOST: "0.0.0.0" }) });
  const app = { name: "web", kind: "script", rel: g.rel, command: [cmd[0], ...cmd[1]].join(" "), status: "starting", proc, before, frontend: true };
  proc.app = app;
  state.apps.push(app);
  return app;
}

// A script that starts several processes, e.g. "concurrently \"npm run server\" \"npm run client\"".
const RUNS_SEVERAL = /\b(concurrently|npm-run-all|run-p|run-s|turbo|nx run-many|lerna run)\b|\s&\s/;

/**
 * The script that starts a backend. In MERN-style repos the root package is the API
 * and its "dev" script also starts the frontend; the frontend is started on its own
 * (with tracing), so that "dev" would start it twice and the second copy can't get
 * its port. Use the server-only script then.
 */
function backendScript(scripts, frontend) {
  const feName = frontend && frontend.rel ? path.basename(frontend.rel).replace(/[^\w-]/g, "") : "";
  const startsFrontend = new RegExp(`\\b(client|frontend|web|ui|vite|react-scripts|next dev${feName ? "|" + feName : ""})\\b`, "i");
  const single = (name) => scripts[name] && !(frontend && RUNS_SEVERAL.test(scripts[name]) && startsFrontend.test(scripts[name]));
  for (const name of ["dev", "dev:server", "server:dev", "dev:api", "dev:backend", "server", "backend", "start:dev", "start"]) {
    if (single(name)) return name;
  }
  return scripts.dev ? "dev" : scripts.start ? "start" : null;
}

/** Ports opened since `before` that could be an app's web server. */
function freshPorts(before, exclude = new Set()) {
  // 9229+ is the Node inspector (--inspect), which never serves the app.
  return [...listeningPorts()].filter((p) => !before.has(p) && !exclude.has(p) && p !== COLLECTOR_PORT && !(p >= 9229 && p <= 9239));
}

class Superseded extends Error {}

async function waitForFrontend(app) {
  const deadline = Date.now() + START_TIMEOUT_MS;
  const check = () => {
    if (relaunchRequested || stopping) throw new Superseded("superseded");
  };
  // Find the port (known for Next/Vite/CRA; detected for scripts).
  while (!app.port && Date.now() < deadline) {
    check();
    if (hasExited(app.proc.child)) break;
    const fresh = freshPorts(app.before);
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
  const followFrom = Date.now() + 8000;
  while (Date.now() < deadline) {
    check();
    if (hasExited(app.proc.child)) {
      throw new Error(`The app stopped while starting (exit code ${app.proc.child.exitCode ?? app.proc.child.signalCode}). Last output: ${app.proc.tail.slice(-4).join(" | ").slice(0, 500)}`);
    }
    const ports = listeningPorts();
    if (!ports.has(app.port) && app.before && Date.now() > followFrom) {
      // The app chose its own port (a start script with PORT=4100 in it, a config with a
      // fixed port), so it ignores the one it was given: follow it to the port it serves pages on.
      const taken = new Set(state.apps.filter((a) => a !== app).map((a) => a.port));
      for (const p of freshPorts(app.before, taken)) {
        const probe = await httpProbe(p);
        if (probe && probe.html) {
          log(`The app is serving on port ${p} instead of ${app.port}; using ${p}.`);
          app.port = p;
          break;
        }
      }
    }
    if (ports.has(app.port)) {
      const probe = await httpProbe(app.port, 120000);
      check();
      if (probe) {
        app.status = "running";
        if (probe.status >= 500) note(`The first page load returned HTTP ${probe.status}. The app may need settings (API keys and the like) it doesn't have here: add them with Settings.`);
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

// ── Launching and restarting the app ──────────────────────────────────────────
let launchPlan = null; // set once dependencies are installed and tracing is added
let launching = null;
let relaunchRequested = false;

/** Stops the app's processes on purpose (for a restart), without reporting them as crashed. */
async function stopApps() {
  const apps = state.apps;
  state.apps = [];
  state.frontend = null;
  await Promise.all(
    apps.map(
      (app) =>
        new Promise((resolve) => {
          app.stopping = true;
          const child = app.proc && app.proc.child;
          if (!child || hasExited(child)) return resolve();
          const force = setTimeout(() => {
            try {
              process.kill(-child.pid, "SIGKILL");
            } catch {
              /* already gone */
            }
            resolve();
          }, 6000);
          child.once("close", () => {
            clearTimeout(force);
            resolve();
          });
          killTree(child);
        }),
    ),
  );
}

async function launchLoop() {
  do {
    relaunchRequested = false;
    const restart = state.apps.length > 0 || state.env.restarts > 0;
    await stopApps();
    if (stopping) return;
    if (restart) state.env = { ...state.env, restarts: state.env.restarts + 1 };
    state.env = { ...state.env, restarting: restart };
    state.notes = state.notes.filter((n) => !n.startsWith("The first page load returned HTTP"));
    try {
      setStage("starting", restart ? "Restarting the app with your settings" : "Starting the app", { error: null, readyAt: null });
      const fe = await startApps(launchPlan);
      await waitForFrontend(fe);
      state.frontend = { port: fe.port, url: previewUrl(fe.port), kind: fe.kind, rel: fe.rel };
      state.env = { ...state.env, restarting: false };
      setStage("ready", "The app is running. Use it in the window and watch the calls.", { readyAt: Date.now() });
    } catch (err) {
      if (err instanceof Superseded) continue;
      state.env = { ...state.env, restarting: false };
      const message = err && err.message ? err.message : String(err);
      setStage("failed", message, { error: message });
    }
  } while (relaunchRequested && !stopping);
}

/**
 * Starts the app, or restarts it when it's already starting or running.
 * Returns false before the app can be started (still installing): settings given
 * then are simply used when it starts.
 */
function requestLaunch(isRestart) {
  if (!launchPlan || stopping) return false;
  if (launching) {
    relaunchRequested = true;
    return true;
  }
  if (isRestart && !state.apps.length && state.stage !== "failed") return false;
  launching = launchLoop().finally(() => {
    launching = null;
  });
  return true;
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
    await scanEnv(plan).catch((err) => log(`Couldn't scan for settings: ${err.message}`));

    await useRequestedNode(plan);
    setStage("installing", `Installing dependencies with ${plan.pm}`);
    for (const dir of plan.installDirs) {
      // A folder with its own lockfile is its own project: install it with its own package manager.
      const own = dir !== WORK && ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock"].some((f) => exists(path.join(dir, f)));
      await installIn(dir, own ? detectPackageManager(dir, (await readJson(path.join(dir, "package.json"))) || {}) : plan.pm);
    }
    await afterInstall(plan);

    setStage("instrumenting", "Adding tracing to the app");
    await writeRuntime(WORK, "web");
    if (plan.frontend) plan.frontend.runtimeFile = await writeRuntime(plan.frontend.dir, "web");

    launchPlan = plan;
    state.env = { ...state.env, canRestart: true };
    requestLaunch(false);
  } catch (err) {
    setStage("failed", err && err.message ? err.message : String(err), { error: err && err.message ? err.message : String(err) });
  }
}

main();
