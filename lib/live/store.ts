// lib/live/store.ts
// Client-side state for a Live X-ray session. Lives outside React so a running
// session (and the events recorded so far) survives switching analysis tabs.

import { useSyncExternalStore } from "react";
import { redactValues } from "./env";
import type { LiveEnvRead, LiveRawEvent, LiveRecording, LiveSession, LiveStatus, LiveTarget } from "./types";

export type LiveMode = "idle" | "starting" | "running" | "ended" | "demo";

export interface LiveLogLine {
  t: number;
  src: string;
  line: string;
}

export interface LiveState {
  mode: LiveMode;
  repoKey: string | null;
  session: LiveSession | null;
  status: LiveStatus | null;
  logs: LiveLogLine[];
  browser: LiveRawEvent[];
  server: LiveRawEvent[];
  clockOffsetMs: number;
  error: string | null;
  appUrl: string | null;
  appReady: boolean;
  inspected: LiveTarget | null;
  sources: Record<string, string>;
  /** Bumped whenever events change (cheap memo key). */
  version: number;
  recording: LiveRecording | null;
  /** Settings the running app read without a value (names and places only). */
  envReads: LiveEnvRead[];
  /** Names of the settings given for this session (the values stay in this module, see envValues). */
  envGiven: string[];
}

const initial: LiveState = {
  mode: "idle",
  repoKey: null,
  session: null,
  status: null,
  logs: [],
  browser: [],
  server: [],
  clockOffsetMs: 0,
  error: null,
  appUrl: null,
  appReady: false,
  inspected: null,
  sources: {},
  version: 0,
  recording: null,
  envReads: [],
  envGiven: [],
};

let state: LiveState = initial;
const listeners = new Set<() => void>();
let es: EventSource | null = null;
// Stream reconnects: an HTTP error (sandbox not listening yet, refused, gone)
// closes an EventSource for good, so those are retried here.
const MAX_STREAM_RETRIES = 12; // about a minute
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let streamFailures = 0;
let streamEverOpened = false;

function clearRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}
let lastSeq = 0;
let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
let pending: { browser: LiveRawEvent[]; server: LiveRawEvent[]; logs: LiveLogLine[]; env: LiveEnvRead[] } = { browser: [], server: [], logs: [], env: [] };
// Values of the settings given for the running session. Only sent to the sandbox;
// never put in state (which can be downloaded) and forgotten when the session ends.
let envValues: Record<string, string> = {};
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let messageListening = false;
const sourceRequests = new Map<string, Promise<string | null>>();

const MAX_EVENTS = 60000;
const MAX_LOGS = 600;

function emit() {
  for (const l of listeners) l();
}

function set(patch: Partial<LiveState>) {
  state = { ...state, ...patch };
  emit();
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    const p = pending;
    pending = { browser: [], server: [], logs: [], env: [] };
    if (!p.browser.length && !p.server.length && !p.logs.length && !p.env.length) return;
    const envReads = p.env.length ? mergeEnvReads(state.envReads, p.env) : state.envReads;
    set({
      envReads,
      browser: p.browser.length ? state.browser.concat(p.browser).slice(-MAX_EVENTS) : state.browser,
      server: p.server.length ? state.server.concat(p.server).slice(-MAX_EVENTS) : state.server,
      logs: p.logs.length ? state.logs.concat(p.logs).slice(-MAX_LOGS) : state.logs,
      version: state.version + 1,
    });
  }, 120);
}

function mergeEnvReads(have: LiveEnvRead[], fresh: LiveEnvRead[]): LiveEnvRead[] {
  const seen = new Set(have.map((r) => r.name + "|" + r.file));
  const out = have.slice();
  for (const r of fresh) {
    const key = r.name + "|" + r.file;
    if (seen.has(key) || out.length >= 300) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

/** Splits setting reads out of a batch and hides any value given for this session. */
function takeEvents(events: LiveRawEvent[], side: "browser" | "server"): LiveRawEvent[] {
  const rest: LiveRawEvent[] = [];
  for (const e of events) {
    if (e.k === "env") {
      if (typeof e.n === "string" && e.n) pending.env.push({ name: e.n, file: e.f || "", line: e.l || 0, side: e.side || side });
    } else rest.push(e);
  }
  return redactValues(rest, Object.values(envValues));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLiveStore(): LiveState {
  return useSyncExternalStore(subscribe, () => state, () => initial);
}

export function getLiveState(): LiveState {
  return state;
}

// ── Messages from the app in the iframe ───────────────────────────────────────

function appOrigin(): string | null {
  try {
    return state.appUrl ? new URL(state.appUrl).origin : null;
  } catch {
    return null;
  }
}

function onMessage(ev: MessageEvent) {
  const data = ev.data as { __ca?: number; events?: LiveRawEvent[] } | null;
  if (!data || data.__ca !== 1 || !Array.isArray(data.events)) return;
  if (state.mode !== "running" || ev.origin !== appOrigin()) return;
  for (const e of takeEvents(data.events, "browser")) {
    if (e.k === "hello") {
      if (!state.appReady) set({ appReady: true });
    } else if (e.k === "location") {
      // Only used for the address bar.
      if (!state.appReady) set({ appReady: true });
      locationListeners.forEach((l) => l(e.url || ""));
    } else if (e.k === "inspect") {
      set({ inspected: e.target || null });
    } else {
      pending.browser.push(e);
    }
  }
  scheduleFlush();
}

const locationListeners = new Set<(url: string) => void>();
export function onAppLocation(listener: (url: string) => void): () => void {
  locationListeners.add(listener);
  return () => {
    locationListeners.delete(listener);
  };
}

function ensureMessageListener() {
  if (messageListening || typeof window === "undefined") return;
  window.addEventListener("message", onMessage);
  window.addEventListener("pagehide", () => {
    const s = state.session;
    if (s && state.mode === "running") {
      fetch(`/api/live/${encodeURIComponent(s.sandboxId)}`, { method: "DELETE", keepalive: true }).catch(() => {});
    }
  });
  messageListening = true;
}

/** Sends a command to the runtime inside the app (inspect, back, reload …). */
export function sendToApp(frame: HTMLIFrameElement | null, cmd: Record<string, unknown>) {
  const origin = appOrigin();
  if (!frame?.contentWindow || !origin) return;
  frame.contentWindow.postMessage({ __ca: 1, ...cmd }, origin);
}

// ── Collector stream (build progress + server events) ─────────────────────────

interface CollectorMessage {
  seq: number;
  type: "hello" | "status" | "log" | "spans";
  status?: LiveStatus;
  now?: number;
  t?: number;
  src?: string;
  line?: string;
  events?: LiveRawEvent[];
}

function applyStatus(status: LiveStatus) {
  const patch: Partial<LiveState> = { status };
  if (status.frontend?.url && status.frontend.url !== state.appUrl) patch.appUrl = status.frontend.url;
  if (status.stage === "failed") patch.error = status.error || status.message;
  set(patch);
}

function isCurrent(session: LiveSession) {
  return state.mode === "running" && state.session?.sandboxId === session.sandboxId;
}

function connectCollector(session: LiveSession) {
  if (es) es.close();
  clearRetry();
  // `since` makes the runner replay only what this page hasn't seen yet.
  const source = new EventSource(`${session.collectorUrl}/stream?t=${encodeURIComponent(session.token)}&since=${lastSeq}`);
  es = source;
  source.onopen = () => {
    streamFailures = 0;
    streamEverOpened = true;
  };
  source.onerror = () => {
    // Network blips reconnect by themselves (readyState CONNECTING).
    if (es !== source || source.readyState !== EventSource.CLOSED || !isCurrent(session)) return;
    streamFailures += 1;
    if (streamFailures > MAX_STREAM_RETRIES) {
      void abandonSession(session);
      return;
    }
    retryTimer = setTimeout(() => {
      if (isCurrent(session)) connectCollector(session);
    }, Math.min(5000, 1000 * streamFailures));
  };
  source.onmessage = (m) => {
    let msg: CollectorMessage;
    try {
      msg = JSON.parse(m.data);
    } catch {
      return;
    }
    if (msg.type === "hello") {
      if (typeof msg.now === "number") set({ clockOffsetMs: msg.now - Date.now() });
      if (msg.status) applyStatus(msg.status);
      return;
    }
    if (msg.seq <= lastSeq) return;
    lastSeq = msg.seq;
    if (msg.type === "status" && msg.status) applyStatus(msg.status);
    else if (msg.type === "log" && msg.line) {
      pending.logs.push({ t: msg.t || Date.now(), src: msg.src || "runner", line: msg.line });
      scheduleFlush();
    } else if (msg.type === "spans" && msg.events) {
      pending.server.push(...takeEvents(msg.events, "server"));
      scheduleFlush();
    }
  };
}

function startKeepAlive(session: LiveSession) {
  stopKeepAlive();
  keepAliveTimer = setInterval(async () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    try {
      const res = await fetch(`/api/live/${encodeURIComponent(session.sandboxId)}`, { method: "PATCH" });
      if (res.status === 410) endSession("This session reached its time limit.");
    } catch {
      /* try again next time */
    }
  }, 120_000);
}

function stopKeepAlive() {
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  keepAliveTimer = null;
}

function endSession(message?: string) {
  envValues = {};
  stopKeepAlive();
  clearRetry();
  if (es) es.close();
  es = null;
  set({ mode: "ended", error: message ?? state.error, appReady: false });
}

/** The stream kept failing: stop the sandbox so it doesn't use credits, and say so. */
async function abandonSession(session: LiveSession) {
  if (streamEverOpened) {
    endSession("Lost the connection to the sandbox, so it was stopped.");
  } else {
    stopKeepAlive();
    clearRetry();
    if (es) es.close();
    es = null;
    set({ mode: "idle", session: null, status: null, error: "Couldn't connect to the sandbox, so it was stopped. Please try again." });
  }
  await fetch(`/api/live/${encodeURIComponent(session.sandboxId)}`, { method: "DELETE" }).catch(() => {});
}

// ── Actions ───────────────────────────────────────────────────────────────────

export async function startLive(owner: string, repo: string, commitSha?: string): Promise<void> {
  ensureMessageListener();
  const repoKey = `${owner}/${repo}`;
  envValues = {};
  set({ ...initial, mode: "starting", repoKey });
  let res: Response;
  try {
    res = await fetch("/api/live/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ owner, repo, commitSha }),
    });
  } catch {
    set({ mode: "idle", error: "Couldn't reach CodeAutopsy. Check your connection." });
    return;
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    set({ mode: "idle", error: body.message || `Starting failed (HTTP ${res.status}).` });
    return;
  }
  const session = body as LiveSession;
  set({ mode: "running", session, status: null });
  lastSeq = 0;
  streamFailures = 0;
  streamEverOpened = false;
  connectCollector(session);
  startKeepAlive(session);
}

export async function stopLive(): Promise<void> {
  const s = state.session;
  endSession("Stopped.");
  if (s) await fetch(`/api/live/${encodeURIComponent(s.sandboxId)}`, { method: "DELETE" }).catch(() => {});
}

export function resetLive() {
  envValues = {};
  stopKeepAlive();
  clearRetry();
  if (es) es.close();
  es = null;
  set({ ...initial });
}

export function loadRecording(recording: LiveRecording, mode: LiveMode = "demo") {
  stopKeepAlive();
  clearRetry();
  if (es) es.close();
  es = null;
  set({
    ...initial,
    mode,
    repoKey: recording.repo,
    browser: recording.browser,
    server: recording.server,
    clockOffsetMs: recording.clockOffsetMs ?? 0,
    sources: recording.sources ?? {},
    version: 1,
    recording,
  });
}

/** The values given for the running session, to fill the settings form again. */
export function getEnvValues(): Record<string, string> {
  return { ...envValues };
}

/**
 * Sends settings straight to the sandbox (never through CodeAutopsy's server).
 * The sandbox restarts the app with them, or uses them when it first starts.
 */
export async function sendEnv(values: Record<string, string>): Promise<{ ok: true; restarting: boolean } | { ok: false; error: string }> {
  const s = state.session;
  if (!s || state.mode !== "running") return { ok: false, error: "The sandbox isn't running." };
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) if (v) vars[k] = v;
  let res: Response;
  try {
    res = await fetch(`${s.collectorUrl}/env`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-ca-token": s.token },
      body: JSON.stringify({ vars }),
    });
  } catch {
    return { ok: false, error: "Couldn't reach the sandbox. Check your connection and try again." };
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string; restarting?: boolean };
  if (!res.ok) {
    if (res.status === 404) return { ok: false, error: "This sandbox was started before settings were supported. Start a new run to use them." };
    return { ok: false, error: body.error || `The sandbox refused the settings (HTTP ${res.status}).` };
  }
  envValues = vars;
  set({ envGiven: Object.keys(vars) });
  return { ok: true, restarting: !!body.restarting };
}

export function clearInspected() {
  set({ inspected: null });
}

/** Loads a file's source: from the recording, the sandbox, or GitHub (public repos). */
export function fetchSource(path: string): Promise<string | null> {
  if (state.sources[path] !== undefined) return Promise.resolve(state.sources[path]);
  const existing = sourceRequests.get(path);
  if (existing) return existing;
  const s = state.session;
  const p = (async () => {
    let text: string | null = null;
    if (s && state.mode === "running") {
      try {
        const res = await fetch(`${s.collectorUrl}/source?t=${encodeURIComponent(s.token)}&path=${encodeURIComponent(path)}`);
        if (res.ok) text = ((await res.json()) as { content?: string }).content ?? null;
      } catch {
        text = null;
      }
    }
    if (text === null && s) {
      try {
        const res = await fetch(`https://raw.githubusercontent.com/${s.owner}/${s.repo}/${s.commitSha}/${path.split("/").map(encodeURIComponent).join("/")}`);
        if (res.ok) text = await res.text();
      } catch {
        text = null;
      }
    }
    if (text !== null) set({ sources: { ...state.sources, [path]: text } });
    sourceRequests.delete(path);
    return text;
  })();
  sourceRequests.set(path, p);
  return p;
}

/** Everything recorded so far, as a file that can be loaded again later. */
export async function exportRecording(files: string[]): Promise<LiveRecording> {
  await Promise.all(files.slice(0, 40).map((f) => fetchSource(f).catch(() => null)));
  return {
    version: 1,
    repo: state.repoKey || "unknown",
    commitSha: state.session?.commitSha ?? state.recording?.commitSha,
    recordedAt: new Date().toISOString(),
    clockOffsetMs: state.clockOffsetMs,
    browser: state.browser,
    server: state.server,
    sources: state.sources,
  };
}

export function isRecording(value: unknown): value is LiveRecording {
  const v = value as LiveRecording;
  return !!v && v.version === 1 && Array.isArray(v.browser) && Array.isArray(v.server);
}
