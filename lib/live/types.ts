// lib/live/types.ts
// Shared types for Live X-ray: the raw events sent by the sandbox runtime and
// the call trees the 3D player shows.

export type LiveSide = "browser" | "server";

export type LiveSpanKind =
  | "fn"
  | "method"
  | "handler"
  | "component"
  | "hook"
  | "effect"
  | "callback"
  | "memo"
  | "route"
  | "fetch"
  | "request"
  | "db";

export type LiveInteractionType = "click" | "submit" | "change" | "key" | "input" | "load" | "server";

export interface LiveTarget {
  tag: string;
  text?: string;
  /** "path/to/File.tsx:12" of the JSX element that rendered the target. */
  src?: string | null;
  id?: string | null;
  type?: string | null;
  rect?: number[];
}

export interface LiveHttpInfo {
  method?: string;
  url?: string;
  path?: string;
  host?: string;
  same?: boolean;
  action?: boolean;
  linked?: boolean;
  status?: number | null;
}

/** Raw event as sent by rt.js (browser) or node-preload.cjs (server). */
export interface LiveRawEvent {
  k: "interaction" | "start" | "end" | "args" | "resp" | "settle" | "location" | "hello" | "inspect" | "error" | "env";
  tr?: string | null;
  id?: string;
  p?: string | null;
  t?: number;
  n?: string;
  f?: string;
  l?: number;
  kd?: string;
  side?: LiveSide;
  svc?: string;
  a?: Record<string, unknown>;
  r?: unknown;
  /** settle: the value a returned promise resolved to … */
  v?: unknown;
  /** … or 1 when it rejected. */
  rej?: number;
  e?: { name: string; message: string };
  st?: number | null;
  http?: LiveHttpInfo;
  db?: { system: string; query: string };
  body?: unknown;
  type?: string;
  target?: LiveTarget;
  url?: string;
  title?: string;
  message?: string;
  source?: string | null;
  key?: string;
}

export interface LiveSpan {
  id: string;
  parentId: string | null;
  traceId: string;
  side: LiveSide;
  service: string;
  kind: LiveSpanKind;
  name: string;
  file?: string;
  line?: number;
  start: number;
  end?: number;
  args?: Record<string, unknown>;
  returned?: unknown;
  hasReturn: boolean;
  /** Set when the function returned a promise that traced code later awaited. */
  settled?: { ok: true; value: unknown } | { ok: false };
  error?: { name: string; message: string };
  http?: LiveHttpInfo;
  db?: { system: string; query: string };
  requestBody?: unknown;
  responseBody?: unknown;
  children: LiveSpan[];
  depth: number;
}

export interface LiveInteraction {
  id: string;
  traceId: string;
  type: LiveInteractionType;
  start: number;
  end: number;
  target: LiveTarget;
  url?: string;
  roots: LiveSpan[];
  spanCount: number;
  serverSpanCount: number;
  errors: string[];
  files: string[];
}

export type LiveStage =
  | "booting"
  | "downloading"
  | "detecting"
  | "installing"
  | "instrumenting"
  | "starting"
  | "ready"
  | "failed"
  | "stopped";

export interface LiveStatus {
  stage: LiveStage;
  message: string;
  error: string | null;
  startedAt: number;
  readyAt: number | null;
  packageManager: string | null;
  frontend: { port: number; url: string; kind: string; rel: string } | null;
  apps: Array<{ name: string; kind: string; rel: string; port?: number; command: string; status: string }>;
  notes: string[];
  /** Missing on runners from before settings existed. */
  env?: LiveEnvStatus;
}

/**
 * Where a setting's value comes from in the sandbox: nowhere ("missing"), the
 * repo's example file ("example", usually a placeholder), the repo's own .env
 * file ("repo") or the person running it ("provided"). Values never leave the sandbox.
 */
export type LiveEnvSource = "missing" | "example" | "repo" | "provided";

export interface LiveEnvVar {
  name: string;
  status: LiveEnvSource;
  /** Up to three "path/to/file.ts:12" places that read it. */
  uses: string[];
  /** Sent to the browser by the framework (NEXT_PUBLIC_, VITE_ …). */
  public: boolean;
}

export interface LiveEnvStatus {
  vars: LiveEnvVar[];
  /** Dependencies are installed, so the app can be (re)started with new settings. */
  canRestart: boolean;
  restarting: boolean;
  restarts: number;
}

/** A setting the running app read while it had no value. */
export interface LiveEnvRead {
  name: string;
  file: string;
  line: number;
  side: LiveSide;
}

/** Returned by POST /api/live/start. */
export interface LiveSession {
  sandboxId: string;
  provider: "e2b" | "local";
  collectorUrl: string;
  token: string;
  hostPattern: string;
  https: boolean;
  owner: string;
  repo: string;
  commitSha: string;
  startedAt: number;
  expiresAt: number;
  maxSessionMs: number;
}

/** A saved session that can be replayed without a sandbox. */
export interface LiveRecording {
  version: 1;
  repo: string;
  commitSha?: string;
  recordedAt: string;
  clockOffsetMs?: number;
  browser: LiveRawEvent[];
  server: LiveRawEvent[];
  sources?: Record<string, string>;
}
