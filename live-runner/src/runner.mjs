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

/**
 * Output lines without terminal colour codes. Many tools colour their output when
 * CI is set (picocolors), and the codes would show up raw in the log and in errors.
 */
function plainLines(buf) {
  // eslint-disable-next-line no-control-regex
  return String(buf).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").split(/\r?\n/);
}

/**
 * The environment a child runs with in `cwd`. PWD is the shell's record of the
 * current folder, inherited unchanged by spawn, so it would name the runner's
 * folder; tools read it instead of process.cwd() (Contentlayer looks for its
 * config in PWD). INIT_CWD is where a package manager was run from: npm, pnpm and
 * Yarn set it for scripts, and apps started straight from their binary (next,
 * vite) need it too.
 */
function childEnv(env, cwd) {
  if (!cwd) return env;
  return { ...(env || process.env), PWD: cwd, INIT_CWD: cwd };
}

function run(cmd, args, { cwd, env: extraEnv, label, timeoutMs, onLine } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: childEnv(extraEnv, cwd), stdio: ["ignore", "pipe", "pipe"], detached: true });
    } catch (err) {
      log(`${cmd}: ${err.message}`, label);
      return resolve({ code: -1, tail: [err.message] });
    }
    children.add(child);
    const tail = [];
    const onData = (buf) => {
      for (const line of plainLines(buf)) {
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
    let timedOut = false;
    if (timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true;
        log(`Timed out after ${Math.round(timeoutMs / 1000)} s`, label);
        killTree(child);
      }, timeoutMs);
    }
    child.on("error", (err) => {
      log(`${cmd}: ${err.message}`, label);
    });
    child.on("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      children.delete(child);
      resolve({ code: code ?? -1, signal, timedOut, tail });
    });
  });
}

function startProcess(name, cmd, args, { cwd, env: extraEnv }) {
  const child = spawn(cmd, args, { cwd, env: childEnv(extraEnv, cwd), stdio: ["ignore", "pipe", "pipe"], detached: true });
  children.add(child);
  const tail = [];
  // The caller sets handle.app; the exit handler uses it rather than looking the
  // app up by name, so a process stopped for a restart never touches its replacement.
  const handle = { child, tail, app: null };
  const onData = (buf) => {
    for (const line of plainLines(buf)) {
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

/**
 * Asks the app on `port` for "/". Tries IPv4 then IPv6 loopback: a dev server
 * told to listen on "localhost" (Astro by default) may be on ::1 only.
 */
async function httpProbe(port, timeoutMs = 4000) {
  return (await httpProbeHost("127.0.0.1", port, timeoutMs)) || (await httpProbeHost("::1", port, Math.min(timeoutMs, 4000)));
}

function httpProbeHost(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const req = http.request({ host, port, path: "/", method: "GET", timeout: timeoutMs, headers: { accept: "text/html" } }, (res) => {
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
  const bytes = await unpack(res, WORK, 300 * 1024 * 1024);
  log(`Downloaded ${(bytes / 1024 / 1024).toFixed(1)} MB`);
  await fetchSubmodules();
}

/** Streams a .tar.gz response into `dest`, dropping its top folder. Returns the bytes read. */
async function unpack(res, dest, maxBytes) {
  const tar = spawn("tar", ["-xzf", "-", "--strip-components=1", "-C", dest], { stdio: ["pipe", "ignore", "pipe"] });
  let bytes = 0;
  let tarErr = "";
  tar.stderr.on("data", (d) => (tarErr += d));
  const body = Readable.fromWeb(res.body);
  await new Promise((resolve, reject) => {
    body.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        body.destroy(new Error(`The repository archive is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`));
        tar.kill();
      }
    });
    body.on("error", reject);
    tar.on("close", (code) => (code === 0 ? resolve() : reject(new Error("Could not unpack the repository. " + tarErr.slice(0, 300)))));
    body.pipe(tar.stdin);
  });
  return bytes;
}

/**
 * GitHub's archives leave git submodules out: their folders arrive empty, and an
 * app that imports from one fails ("Failed to resolve import ../realworld/...").
 * Public GitHub submodules are fetched at the commit the repo pins. The pinned
 * commit comes from GitHub's contents API (public repos need no token).
 */
async function fetchSubmodules() {
  let text;
  try {
    text = await fsp.readFile(path.join(WORK, ".gitmodules"), "utf8");
  } catch {
    return;
  }
  const repoInfo = /^https:\/\/(?:codeload\.github\.com|api\.github\.com\/repos)\/([^/]+)\/([^/]+)\/(?:tar\.gz|tarball|legacy\.tar\.gz)\/([^?]+)/.exec(TARBALL);
  const subs = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[submodule\b/.test(line)) subs.push({});
    const m = /^\s*(path|url)\s*=\s*(.+?)\s*$/.exec(line);
    if (m && subs.length) subs[subs.length - 1][m[1]] = m[2];
  }
  const headers = { "user-agent": "CodeAutopsy-Live", accept: "application/vnd.github+json" };
  for (const sm of subs.slice(0, 10)) {
    if (!sm.path) continue;
    const dest = path.resolve(WORK, sm.path);
    if (!dest.startsWith(WORK + path.sep)) continue;
    try {
      if (!repoInfo) throw new Error("the repository isn't on GitHub");
      const [, owner, repo, ref] = repoInfo;
      const encoded = sm.path.split("/").map(encodeURIComponent).join("/");
      const metaRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${encoded}?ref=${encodeURIComponent(decodeURIComponent(ref))}`, { headers });
      if (!metaRes.ok) throw new Error(`GitHub answered HTTP ${metaRes.status}`);
      const meta = await metaRes.json();
      if (meta.type !== "submodule" || !meta.sha) continue;
      const gh = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(meta.submodule_git_url || sm.url || "");
      if (!gh) throw new Error("only GitHub submodules can be fetched");
      const res = await fetch(`https://codeload.github.com/${gh[1]}/${gh[2]}/tar.gz/${meta.sha}`, { headers: { "user-agent": "CodeAutopsy-Live" }, redirect: "follow" });
      if (!res.ok || !res.body) throw new Error(`downloading it failed (HTTP ${res.status})`);
      await fsp.mkdir(dest, { recursive: true });
      await unpack(res, dest, 200 * 1024 * 1024);
      log(`Fetched the git submodule ${sm.path} (${gh[1]}/${gh[2]})`);
    } catch (err) {
      note(`Couldn't fetch the git submodule ${sm.path}: ${err.message}. Files from it will be missing.`);
    }
  }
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
  // Frameworks whose dev servers ignore PORT/HOST and need flags (see FRAMEWORK_DEV).
  if (d.astro) return "astro";
  if (d.nuxt || d.nuxi) return "nuxt";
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

// Vite-based frameworks that serve pages without an index.html of their own.
const VITE_FRAMEWORKS = ["@sveltejs/kit", "@remix-run/dev", "@react-router/dev", "@tanstack/react-start", "@tanstack/start", "@tanstack/solid-start", "vike", "@builder.io/qwik-city", "@solidjs/start", "@analogjs/platform", "waku"];

/**
 * Lower is more likely the app a person means. In a monorepo many packages build
 * with Vite or list a server framework, but only some are apps: a CLI (twenty's
 * create-twenty-app) or a component library has a vite.config and serves 404.
 */
function rank(p, rootScripts = "") {
  let score = 0;
  if (SIDE_PACKAGE.test(p.rel)) score += 100;
  if (p.rel === "") score -= 5;
  const base = p.rel.split("/").pop();
  if (/(^|[-_.])(web|client|front|frontend|app|site|website|www|ui|dashboard)$/.test(base)) score -= 3;
  // Named in the root package's scripts ("nx run-many -t start -p twenty-server twenty-front").
  const name = p.pkg && typeof p.pkg.name === "string" ? p.pkg.name : "";
  if (p.rel && rootScripts && [name, base].some((n) => n && new RegExp(`(^|[\\s'"/=:,])${n.replace(/[^\w@/-]/g, "\\$&")}([\\s'"/:,]|$)`).test(rootScripts))) score -= 4;
  // A package with a "bin" is a command-line tool.
  if (p.pkg && p.pkg.bin) score += 50;
  // Vite serves index.html as the page; without one (and no framework that makes pages) it's a library build.
  const d = deps(p.pkg);
  if (p.kind === "vite" && !exists(path.join(p.dir, "index.html")) && !VITE_FRAMEWORKS.some((f) => d[f])) score += 50;
  // Nx says which projects are applications.
  try {
    const nx = JSON.parse(fs.readFileSync(path.join(p.dir, "project.json"), "utf8"));
    if (nx.projectType === "library") score += 20;
    else if (nx.projectType === "application") score -= 2;
  } catch {
    /* not an Nx project */
  }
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

  const rootScripts = Object.values((rootPkg && rootPkg.pkg.scripts) || {}).join("\n");
  const byRank = (a, b) => rank(a, rootScripts) - rank(b, rootScripts);
  const frontends = pkgs.filter((p) => ["next", "vite", "cra", "astro", "nuxt"].includes(p.kind)).sort(byRank);
  const frontend = frontends[0] || null;
  const backends = pkgs
    .filter((p) => p.kind === "node-server" && p !== frontend && !SIDE_PACKAGE.test(p.rel))
    .sort(byRank)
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

// pnpm 10+ skips dependencies' build scripts (esbuild, sharp, Tailwind's oxide)
// unless each is approved, and pnpm 11+ fails the install over it. In a throwaway
// sandbox they run, as npm and Yarn run them. Before `pnpm run`, pnpm 10+ also
// re-checks the install; the runner installed already. pnpm 11+ reads pnpm_config_*,
// which npm ignores. pnpm 10 reads npm_config_*, which npm 11 warns about (and its
// next major rejects), so those go to pnpm projects only.
function pnpmEnv(pm) {
  const env = { pnpm_config_dangerously_allow_all_builds: "true", pnpm_config_verify_deps_before_run: "false" };
  if (pm === "pnpm") Object.assign(env, { npm_config_dangerously_allow_all_builds: "true", npm_config_verify_deps_before_run: "false" });
  return env;
}

function installEnv(pm) {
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
    ...pnpmEnv(pm),
    NODE_OPTIONS: "",
  };
}

async function installIn(dir, pm) {
  const label = "install" + (dir === WORK ? "" : ":" + path.relative(WORK, dir));
  const e = installEnv(pm);
  const opts = { cwd: dir, env: e, label, timeoutMs: INSTALL_TIMEOUT_MS };
  let r;
  let first = null; // the first attempt, when a retry follows: its error says more than the retry's
  if (pm === "pnpm") {
    r = await run("corepack", ["pnpm", "install", "--no-frozen-lockfile"], opts);
    if (r.code !== 0 && !r.timedOut) {
      first = r;
      r = await run("npx", ["-y", "pnpm@9", "install", "--no-frozen-lockfile"], opts);
    }
  } else if (pm === "yarn") {
    r = await run("corepack", ["yarn", "install"], opts);
    if (r.code !== 0 && !r.timedOut) {
      first = r;
      if (isYarnBerry(dir)) {
        // Yarn 2+: the usual failure is a dependency's build step (a postinstall that
        // needs a database or a key). Install without builds; the app's own steps,
        // such as prisma generate, run afterwards. (Yarn 1 flags mean nothing here.)
        log("Retrying without dependency build steps (--mode=skip-build)", label);
        r = await run("corepack", ["yarn", "install", "--mode=skip-build"], opts);
      } else {
        r = await run("npx", ["-y", "yarn@1", "install", "--non-interactive", "--ignore-engines"], opts);
      }
    }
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
  if (r.code !== 0) {
    const where = path.relative(WORK, dir) || "the repo root";
    if (r.timedOut) throw new Error(`Installing dependencies in ${where} took longer than ${Math.round(INSTALL_TIMEOUT_MS / 60000)} minutes.`);
    throw new Error(`Installing dependencies ${installFailure([first, r].filter(Boolean), where)}`);
  }
}

const INSTALL_WHY = /\b(YN0001|YN0009|YN0018|YN0028|YN0035|ERR_PNPM_\w+|ERESOLVE|ENOENT|EACCES|gyp ERR!|error)\b|ERR!|heap out of memory/i;
/** The lines of a failed install that say why, rather than its last lines (often a summary or a retry's warnings). */
function installWhy(r) {
  return r.tail.filter((l) => INSTALL_WHY.test(l) && !/YN0050|deprecated/i.test(l));
}
function wasKilled(r) {
  return r.signal === "SIGKILL" || r.code === 137;
}
/**
 * Why the install failed, from the attempts made (the first one, then any retry).
 * An attempt that printed an error says the most; one the system killed prints
 * nothing (out of memory); otherwise the first attempt's last lines and exit code.
 */
function installFailure(attempts, where) {
  const killed = attempts.some(wasKilled);
  const told = attempts.find((a) => installWhy(a).length);
  const clean = (lines) => lines.join(" | ").replace(/\s+/g, " ").slice(0, 400);
  if (told) return `failed in ${where}: ${clean(installWhy(told).slice(0, 3))}${killed && wasKilled(attempts[0]) && told !== attempts[0] ? " (the first attempt was killed by the system, most likely for running out of memory)" : ""}`;
  if (killed) return `in ${where} was killed by the system, most likely for running out of memory.`;
  const a = attempts[0];
  return `failed in ${where} (exit ${a.signal || a.code}): ${clean(a.tail.slice(-3))}`;
}

function isYarnBerry(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (exists(path.join(d, ".yarnrc.yml"))) return true;
    if (d === WORK || d === path.dirname(d)) break;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(WORK, "package.json"), "utf8"));
    return /^yarn@([2-9]|\d{2,})\./.test(pkg.packageManager || "");
  } catch {
    return false;
  }
}

/** The files a package.json says it provides at runtime (main, module, exports), without type files or patterns. */
function entryFiles(pkg) {
  const out = [];
  const add = (v) => {
    if (typeof v === "string") {
      if (!v.includes("*") && !/\.d\.[cm]?ts$/.test(v)) out.push(v);
    } else if (v && typeof v === "object") {
      for (const x of Object.values(v)) add(x);
    }
  };
  add(pkg.main);
  add(pkg.module);
  add(pkg.exports);
  return out;
}

/**
 * Monorepo packages the apps import that have to be built first: their package.json
 * points at files (dist/index.mjs) that a fresh checkout doesn't have. Nx and
 * Turborepo build them first ("dependsOn": ["^build"]); started directly, the app
 * fails on "Cannot find module .../dist/...". Builds them, dependencies first.
 */
async function buildWorkspaceDeps(plan) {
  const byName = new Map(plan.packages.filter((p) => p.rel && p.pkg && typeof p.pkg.name === "string").map((p) => [p.pkg.name, p]));
  if (!byName.size) return;
  // A workspace link, not a published package that happens to share the name.
  const linked = (name, spec, from) => {
    const dep = byName.get(name);
    return dep && dep !== from && (plan.workspaces || /^(workspace|file|link):/.test(String(spec))) ? dep : null;
  };
  const needsBuild = (p) => {
    const files = entryFiles(p.pkg);
    return !!(p.pkg.scripts && p.pkg.scripts.build && files.length && files.some((f) => !exists(path.join(p.dir, f))));
  };
  const order = [];
  // Building a package needs the packages it builds against first, devDependencies included.
  const queue = (p, stack = new Set()) => {
    if (order.includes(p) || stack.has(p)) return;
    stack.add(p);
    for (const [name, spec] of Object.entries({ ...deps(p.pkg), ...p.pkg.peerDependencies })) {
      const dep = linked(name, spec, p);
      if (dep && needsBuild(dep)) queue(dep, stack);
    }
    stack.delete(p);
    order.push(p);
  };
  // What the apps load: their own dependencies and devDependencies, and below that
  // only what a package needs at runtime (a library's devDependencies are its build tools).
  const seen = new Set();
  const visit = (p, isApp) => {
    for (const [name, spec] of Object.entries(isApp ? deps(p.pkg) : { ...p.pkg.dependencies, ...p.pkg.peerDependencies })) {
      const dep = linked(name, spec, p);
      if (!dep || seen.has(dep)) continue;
      seen.add(dep);
      visit(dep, false);
      if (needsBuild(dep)) queue(dep);
    }
  };
  for (const app of [plan.frontend, ...plan.backends].filter(Boolean)) visit(app, true);
  if (!order.length) return;
  setStage("installing", `Building ${order.length === 1 ? "a package" : order.length + " packages"} from this repo that the app imports`);
  const until = Date.now() + 8 * 60 * 1000;
  for (const dep of order) {
    if (Date.now() > until) {
      note(`Stopped building the repo's own packages after 8 minutes; ${dep.pkg.name} and any after it weren't built.`);
      break;
    }
    const pm = pmFor(plan, dep.dir);
    const [cmd, args] = scriptCommand(pm, "build");
    const r = await run(cmd, args, { cwd: dep.dir, env: installEnv(pm), label: "build:" + dep.pkg.name, timeoutMs: Math.max(30000, until - Date.now()) });
    if (r.code !== 0) {
      const why = r.tail.find((l) => /error/i.test(l)) || r.tail[r.tail.length - 1] || "";
      note(`Building ${dep.pkg.name} (${dep.rel}), which the app imports, failed: ${why.trim().slice(0, 200)}`);
    }
  }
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
  // Contentlayer: its Next.js plugin starts generating content as the first page
  // compiles without waiting for it, so that compile fails on "contentlayer/generated".
  // Generate it first, as the repo's own build does.
  for (const p of plan.packages) {
    const d = deps(p.pkg);
    if (!(d.contentlayer || d.contentlayer2 || d["next-contentlayer"] || d["next-contentlayer2"])) continue;
    if (!["contentlayer.config.ts", "contentlayer.config.js", "contentlayer.config.mjs"].some((f) => exists(path.join(p.dir, f)))) continue;
    const bin = binPath(p.dir, "contentlayer2") || binPath(p.dir, "contentlayer");
    if (!bin) continue;
    const r = await run(bin, ["build"], { cwd: p.dir, env: installEnv(), label: "contentlayer", timeoutMs: 180000 });
    if (r.code !== 0) {
      const why = r.tail.find((l) => /error/i.test(l)) || r.tail[r.tail.length - 1] || "";
      note(`Generating the Contentlayer content failed, so pages that import it may show an error at first: ${why.trim().slice(0, 240)}`);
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
    // Always plain JavaScript: a vite.config.ts the project's type checker covers
    // (vite-plugin-checker shows errors in the page) would flag the wrapper's untyped
    // code and its import from outside the repo. Vite bundles the TypeScript it imports.
    target = path.join(app.dir, "vite.config.mjs");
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
function appEnv(svc, extra, pm) {
  const e = { ...process.env };
  delete e.CA_GITHUB_TOKEN;
  const preload = path.join(HERE, "node-preload.cjs");
  return {
    ...e,
    ...pnpmEnv(pm),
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

const LOCKFILES = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock"];

/**
 * The package manager for a folder: a folder with its own lockfile is its own
 * project (a MERN repo's frontend with a package-lock.json under a pnpm root).
 * Its scripts run with the same one that installed it: pnpm 10+ re-installs
 * before `pnpm run` in a folder npm installed, and two copies of a package
 * (ESLint's React plugin, here) then break the build.
 */
function pmFor(plan, dir) {
  if (dir === WORK || !LOCKFILES.some((f) => exists(path.join(dir, f)))) return plan.pm;
  let pkg = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  } catch {
    /* keep {} */
  }
  return detectPackageManager(dir, pkg);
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
    if (script) cmd = scriptCommand(pmFor(plan, b.dir), script);
    else if (b.pkg.main) cmd = ["node", [b.pkg.main]];
    else continue;
    const before = listeningPorts();
    const proc = startProcess(name, cmd[0], cmd[1], { cwd: b.dir, env: appEnv(name, runtimeExtra(b.dir), pmFor(plan, b.dir)) });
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
    } else if (FRAMEWORK_DEV[fe.kind]) {
      // Started with their own CLI and flags: Astro and Nuxt ignore PORT/HOST, and
      // Astro listens on localhost only (IPv6 ::1 on recent Node), out of the preview's reach.
      const fw = FRAMEWORK_DEV[fe.kind];
      port = await reusePort(fe.lastPort, fw.port);
      // Wrapped once; the port is a CLI flag, so a restart reuses the wrapper.
      if (!fe.fwWrapped) {
        fe.fwWrapped = true;
        await wrapFrameworkConfig(fe, fw).catch((err) => note(`Couldn't add tracing to the ${fw.name} config (${err.message}); the app runs without it.`));
      }
      const bin = binPath(fe.dir, fw.bin);
      const args = ["dev", "--host", "0.0.0.0", "--port", String(port)];
      cmd = bin ? [bin, args] : ["npx", ["--no-install", fw.bin, ...args]];
      extra.PORT = String(port);
    } else if (fe.kind === "vite") {
      port = await reusePort(fe.lastPort, 5173);
      await wrapViteConfig(fe, port);
      const bin = binPath(fe.dir, "vite");
      const devScript = scripts.dev || "";
      if (bin && (/^\s*vite(\s|$)/.test(devScript) || !devScript)) cmd = [bin, ["--host", "0.0.0.0", "--port", String(port), "--strictPort"]];
      else cmd = scriptCommand(pmFor(plan, fe.dir), scripts.dev ? "dev" : "start");
      extra.PORT = String(port);
    } else {
      port = await reusePort(fe.lastPort, 3000);
      Object.assign(extra, { PORT: String(port), HOST: "0.0.0.0", DANGEROUSLY_DISABLE_HOST_CHECK: "true" });
      if (ON_E2B) extra.WDS_SOCKET_PORT = "443";
      cmd = scriptCommand(pmFor(plan, fe.dir), scripts.start ? "start" : "dev");
      // Picked up by node-preload.cjs inside react-scripts, which adds the tracing loader to CRA's webpack config.
      extra.CA_CRA_WEBPACK = JSON.stringify({
        loaderPath: path.join(HERE, "webpack-loader.cjs"),
        repoRoot: WORK,
        runtimeFile: fe.runtimeFile,
        transformPath: path.join(HERE, "transform.cjs"),
      });
    }
    fe.lastPort = port;
    // Ports already in use, so a frontend that picks its own port can be found (see waitForFrontend).
    const before = listeningPorts();
    const proc = startProcess("web", cmd[0], cmd[1], { cwd: fe.dir, env: appEnv("web", extra, pmFor(plan, fe.dir)) });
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
  const cmd = scriptCommand(pmFor(plan, g.dir), scripts.dev ? "dev" : "start");
  const before = listeningPorts();
  const proc = startProcess("web", cmd[0], cmd[1], { cwd: g.dir, env: appEnv("web", { ...runtimeExtra(g.dir), PORT: String(port), HOST: "0.0.0.0" }, pmFor(plan, g.dir)) });
  const app = { name: "web", kind: "script", rel: g.rel, command: [cmd[0], ...cmd[1]].join(" "), status: "starting", proc, before, frontend: true };
  proc.app = app;
  state.apps.push(app);
  return app;
}

const FRAMEWORK_DEV = {
  astro: { name: "Astro", bin: "astro", port: 4321, config: "astro.config", exts: [".mjs", ".ts", ".mts", ".js", ".cjs", ".cts"] },
  nuxt: { name: "Nuxt", bin: "nuxt", port: 3000, config: "nuxt.config", exts: [".ts", ".js", ".mjs", ".mts", ".cjs", ".cts"] },
};

/**
 * Astro and Nuxt: the user's config moves aside and a wrapper adds the Vite plugin
 * under `vite` (vite-plugin.mjs wrapFramework). Both load their config through
 * their own bundler (Vite, jiti), so the wrapper can import a TypeScript config.
 */
async function wrapFrameworkConfig(app, fw) {
  const found = fw.exts.map((x) => fw.config + x).find((n) => exists(path.join(app.dir, n)));
  let userImport = "const userConfig = {};";
  if (found) {
    const userName = `${fw.config}.ca-user${path.extname(found)}`;
    await fsp.rename(path.join(app.dir, found), path.join(app.dir, userName));
    userImport = `import * as userMod from "./${userName}";\nconst userConfig = userMod.default ?? userMod;`;
  }
  const opts = {
    repoRoot: WORK,
    runtimeFile: app.runtimeFile,
    transformPath: path.join(HERE, "transform.cjs"),
    publicHttps: ON_E2B && PUBLIC_HTTPS,
  };
  const pluginPath = path.join(HERE, "vite-plugin.mjs");
  await fsp.writeFile(
    path.join(app.dir, fw.config + ".mjs"),
    `// Written by CodeAutopsy Live: loads the original config and adds tracing.\n${userImport}\nimport ca from ${JSON.stringify(pluginPath)};\nexport default ca.wrapFramework(userConfig, ${JSON.stringify(opts)});\n`,
  );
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

/**
 * When an app's last output names settings that have no real value here (an app
 * that checks for NEXTAUTH_SECRET at startup and exits), say which ones, so the
 * person knows what to add rather than reading a stack trace.
 */
function needsSettingsHint(tail) {
  const text = tail.join("\n");
  const names = (state.env.vars || [])
    .filter((v) => (v.status === "missing" || v.status === "example") && new RegExp(`(^|[^A-Za-z0-9_])${v.name.replace(/[^\w]/g, "\\$&")}([^A-Za-z0-9_]|$)`).test(text))
    .map((v) => v.name)
    .slice(0, 5);
  if (!names.length) return "";
  const list = names.length === 1 ? names[0] : names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
  return ` It needs a value for ${list}: add ${names.length === 1 ? "it" : "them"} in Settings and the app restarts with ${names.length === 1 ? "it" : "them"}.`;
}

class Superseded extends Error {}

async function waitForFrontend(app) {
  const deadline = Date.now() + START_TIMEOUT_MS;
  const check = () => {
    if (relaunchRequested || stopping) throw new Superseded("superseded");
  };
  // Find the port (known for Next/Vite/CRA; detected for scripts). A dev script can
  // open several: Remix's dev server (3001) sits beside the app (3000), a websocket
  // or HMR server beside the page server. A page that loads (2xx/3xx HTML) wins at
  // once; an HTML error page only after a while, in case the real one is still coming.
  const startedAt = Date.now();
  while (!app.port && Date.now() < deadline) {
    check();
    if (hasExited(app.proc.child)) break;
    const fresh = freshPorts(app.before);
    let best = null;
    for (const p of fresh) {
      const probe = await httpProbe(p);
      const score = !probe ? 0 : probe.html && probe.status < 400 ? 3 : probe.html ? 2 : 1;
      if (score && (!best || score > best.score)) best = { port: p, score };
      if (score === 3) break;
    }
    if (best && (best.score === 3 || (best.score === 2 && Date.now() - startedAt > 20000))) app.port = best.port;
    if (!app.port && fresh.length && Date.now() > deadline - START_TIMEOUT_MS / 2) app.port = best ? best.port : fresh[0];
    await sleep(1000);
  }
  if (!app.port) throw new Error(`The app didn't start listening on a port.${needsSettingsHint(app.proc.tail)} Last output: ${app.proc.tail.slice(-3).join(" | ").slice(0, 400)}`);

  setStage("starting", `Waiting for the app on port ${app.port} (the first page compile can take a minute)`);
  const followFrom = Date.now() + 8000;
  while (Date.now() < deadline) {
    check();
    if (hasExited(app.proc.child)) {
      throw new Error(`The app stopped while starting (exit code ${app.proc.child.exitCode ?? app.proc.child.signalCode}).${needsSettingsHint(app.proc.tail)} Last output: ${app.proc.tail.slice(-4).join(" | ").slice(0, 500)}`);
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
    for (const dir of plan.installDirs) await installIn(dir, pmFor(plan, dir));
    await afterInstall(plan);
    await buildWorkspaceDeps(plan);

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
