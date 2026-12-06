// lib/live/trace.ts
// Turns the raw event streams from the sandbox into one call tree per user
// action (click, submit, page load …). Browser and server events arrive on two
// different channels and clocks; server requests are joined to the browser
// request that caused them by the W3C traceparent header, or else by method,
// path and time.

import type {
  LiveInteraction,
  LiveInteractionType,
  LiveRawEvent,
  LiveSide,
  LiveSpan,
  LiveSpanKind,
} from "./types";

const KINDS = new Set<LiveSpanKind>([
  "fn", "method", "handler", "component", "hook", "effect", "callback", "memo", "route", "fetch", "request", "db",
]);
const INTERACTION_TYPES = new Set<LiveInteractionType>(["click", "submit", "change", "key", "input", "load"]);

function toKind(kd: string | undefined): LiveSpanKind {
  return kd && KINDS.has(kd as LiveSpanKind) ? (kd as LiveSpanKind) : "fn";
}

function newSpan(ev: LiveRawEvent, side: LiveSide, offset: number): LiveSpan {
  return {
    id: String(ev.id),
    parentId: ev.p ?? null,
    traceId: ev.tr ?? "",
    side,
    service: ev.svc || (side === "browser" ? "web" : "server"),
    kind: toKind(ev.kd),
    name: ev.n || "anonymous",
    file: ev.f,
    line: ev.l,
    start: (ev.t ?? 0) - offset,
    args: ev.a,
    hasReturn: false,
    http: ev.http ? { ...ev.http } : undefined,
    db: ev.db,
    requestBody: ev.body,
    children: [],
    depth: 0,
  };
}

/**
 * Builds interactions from raw events.
 * @param clockOffsetMs sandbox clock minus browser clock (server times are shifted by it)
 */
export function buildInteractions(
  browser: LiveRawEvent[],
  server: LiveRawEvent[],
  clockOffsetMs = 0,
): LiveInteraction[] {
  const spans = new Map<string, LiveSpan>();
  const interactions = new Map<string, LiveInteraction>();
  const byTrace = new Map<string, LiveInteraction>();
  const errorsByTrace = new Map<string, string[]>();

  const ingest = (ev: LiveRawEvent, side: LiveSide, offset: number) => {
    if (!ev || typeof ev !== "object") return;
    switch (ev.k) {
      case "interaction": {
        if (side !== "browser" || !ev.id || !ev.tr) return;
        const type = INTERACTION_TYPES.has(ev.type as LiveInteractionType) ? (ev.type as LiveInteractionType) : "click";
        const it: LiveInteraction = {
          id: ev.id,
          traceId: ev.tr,
          type,
          start: ev.t ?? 0,
          end: ev.t ?? 0,
          target: ev.target || { tag: "?" },
          url: ev.url,
          roots: [],
          spanCount: 0,
          serverSpanCount: 0,
          errors: [],
          files: [],
        };
        interactions.set(it.id, it);
        byTrace.set(it.traceId, it);
        return;
      }
      case "start": {
        if (!ev.id || spans.has(ev.id)) return;
        spans.set(ev.id, newSpan(ev, side, offset));
        return;
      }
      case "end": {
        const sp = ev.id ? spans.get(ev.id) : undefined;
        if (!sp) return;
        sp.end = (ev.t ?? sp.start) - offset;
        if ("r" in ev) {
          sp.returned = ev.r;
          sp.hasReturn = true;
        }
        if (ev.e) sp.error = ev.e;
        if (ev.st !== undefined && sp.http) sp.http.status = ev.st;
        return;
      }
      case "args": {
        const sp = ev.id ? spans.get(ev.id) : undefined;
        if (sp) sp.args = ev.a;
        return;
      }
      case "resp": {
        const sp = ev.id ? spans.get(ev.id) : undefined;
        if (sp) sp.responseBody = ev.body;
        return;
      }
      case "settle": {
        const sp = ev.id ? spans.get(ev.id) : undefined;
        if (sp && !sp.settled) sp.settled = ev.rej ? { ok: false } : { ok: true, value: ev.v };
        return;
      }
      case "error": {
        if (!ev.message) return;
        const key = ev.tr || "";
        const list = errorsByTrace.get(key) || [];
        list.push(ev.message + (ev.source ? ` (${ev.source})` : ""));
        errorsByTrace.set(key, list);
        return;
      }
      default:
        return;
    }
  };

  for (const ev of browser) ingest(ev, "browser", 0);
  for (const ev of server) ingest(ev, "server", clockOffsetMs);

  // Attach spans to parents.
  const orphanRequests: LiveSpan[] = [];
  for (const sp of spans.values()) {
    const parent = sp.parentId ? spans.get(sp.parentId) : undefined;
    if (parent) {
      parent.children.push(sp);
      continue;
    }
    const it = sp.parentId ? interactions.get(sp.parentId) : undefined;
    if (it) {
      it.roots.push(sp);
      continue;
    }
    if (sp.side === "server" && sp.kind === "request") orphanRequests.push(sp);
  }

  // Join server requests that have no traceparent link (cross-origin calls)
  // to a browser request with the same method and path at the same time.
  const browserFetches = [...spans.values()].filter((s) => s.side === "browser" && s.kind === "fetch");
  const claimed = new Set<string>();
  for (const f of browserFetches) if (f.children.some((c) => c.side === "server")) claimed.add(f.id);
  const loads = [...interactions.values()].filter((i) => i.type === "load").sort((a, b) => a.start - b.start);
  const serverOnly: LiveInteraction[] = [];

  for (const req of orphanRequests.sort((a, b) => a.start - b.start)) {
    const method = req.http?.method;
    const path = req.http?.path;
    let best: LiveSpan | null = null;
    let bestGap = Infinity;
    for (const f of browserFetches) {
      if (claimed.has(f.id) || f.http?.method !== method || f.http?.path !== path) continue;
      const until = (f.end ?? f.start + 30000) + 250;
      if (req.start < f.start - 250 || req.start > until) continue;
      const gap = Math.abs(req.start - f.start);
      if (gap < bestGap) {
        best = f;
        bestGap = gap;
      }
    }
    if (best) {
      claimed.add(best.id);
      req.parentId = best.id;
      best.children.push(req);
      continue;
    }
    // The HTML document request comes before the page's runtime starts.
    if (method === "GET") {
      const load = [...loads].reverse().find((l) => req.start <= l.start + 1000 && req.start >= l.start - 20000 && pathOf(l.url) === path);
      if (load) {
        req.parentId = load.id;
        load.roots.push(req);
        continue;
      }
    }
    const it: LiveInteraction = {
      id: "server-" + req.id,
      traceId: req.traceId,
      type: "server",
      start: req.start,
      end: req.end ?? req.start,
      target: { tag: "request", text: req.name },
      roots: [req],
      spanCount: 0,
      serverSpanCount: 0,
      errors: [],
      files: [],
    };
    req.parentId = it.id;
    serverOnly.push(it);
  }

  const all = [...interactions.values(), ...serverOnly];
  for (const it of all) {
    it.roots.sort((a, b) => a.start - b.start);
    const files: string[] = [];
    let count = 0;
    let serverCount = 0;
    let end = it.start;
    const walk = (sp: LiveSpan, depth: number) => {
      sp.depth = depth;
      sp.traceId = it.traceId;
      count++;
      if (sp.side === "server") serverCount++;
      if (sp.file && !files.includes(sp.file)) files.push(sp.file);
      if (sp.error) it.errors.push(`${sp.name}: ${sp.error.message}`);
      end = Math.max(end, sp.end ?? sp.start);
      sp.children.sort((a, b) => a.start - b.start);
      for (const c of sp.children) walk(c, depth + 1);
    };
    for (const r of it.roots) walk(r, 0);
    it.spanCount = count;
    it.serverSpanCount = serverCount;
    it.end = end;
    it.files = files;
    const errs = errorsByTrace.get(it.traceId);
    if (errs) it.errors.push(...errs);
  }
  return all.sort((a, b) => a.start - b.start);
}

function pathOf(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).pathname;
  } catch {
    return undefined;
  }
}

// ── What the player shows ─────────────────────────────────────────────────────

export interface ViewOptions {
  /** Show React component renders and hooks. */
  showRenders: boolean;
  /** Show small callbacks (array map/filter, promise executors …). */
  showCallbacks: boolean;
  maxSteps?: number;
}

export interface PlayStep {
  index: number;
  span: LiveSpan;
  /** Index of the nearest visible ancestor, or null when it is called by the user action itself. */
  parent: number | null;
  depth: number;
}

const RENDER_KINDS = new Set<LiveSpanKind>(["component", "hook", "memo"]);
const SMALL_CALLBACK = /^(map|filter|forEach|find|findIndex|reduce|some|every|sort|flatMap|then|catch|finally|new Promise|setTimeout|requestAnimationFrame|queueMicrotask) callback$/;

export function isHidden(span: LiveSpan, opts: ViewOptions): boolean {
  if (!opts.showRenders && RENDER_KINDS.has(span.kind)) return true;
  if (!opts.showCallbacks && span.kind === "callback" && SMALL_CALLBACK.test(span.name)) return true;
  return false;
}

/** Depth-first list of the spans to animate, in call order. */
export function playbackSteps(it: LiveInteraction, opts: ViewOptions): PlayStep[] {
  const steps: PlayStep[] = [];
  const max = opts.maxSteps ?? 400;
  const visit = (sp: LiveSpan, parent: number | null, depth: number) => {
    if (steps.length >= max) return;
    let next = parent;
    let nextDepth = depth;
    if (!isHidden(sp, opts)) {
      steps.push({ index: steps.length, span: sp, parent, depth });
      next = steps.length - 1;
      nextDepth = depth + 1;
    }
    for (const c of sp.children) visit(c, next, nextDepth);
  };
  for (const r of it.roots) visit(r, null, 0);
  return steps;
}

/** Components that re-rendered during the interaction (shown as a summary when renders are hidden). */
export function renderedComponents(it: LiveInteraction): string[] {
  const names: string[] = [];
  const walk = (sp: LiveSpan) => {
    if (sp.kind === "component" && !names.includes(sp.name)) names.push(sp.name);
    sp.children.forEach(walk);
  };
  it.roots.forEach(walk);
  return names;
}

/** Short label for the interaction list, e.g. `Click "Add todo"`. */
export function interactionLabel(it: LiveInteraction): string {
  const text = it.target.text ? `"${it.target.text}"` : `<${it.target.tag}>`;
  switch (it.type) {
    case "click": return `Click ${text}`;
    case "submit": return `Submit ${text}`;
    case "change": return `Change ${text}`;
    case "key": return `Enter in ${text}`;
    case "input": return `Typing in ${text}`;
    case "load": return `Page load ${it.target.text || ""}`.trim();
    case "server": return it.target.text || "Server request";
  }
}

// UUIDs, long hex ids, numbers and long tokens that contain a digit.
const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{12,}|\d+|(?=[^/]*\d)[\w~.%-]{16,})$/i;

/** `/api/todos/3227…a828/toggle?x=1` → `/api/todos/:id/toggle?…`, for labels (details keep the full URL). */
export function shortPath(path: string): string {
  const q = path.indexOf("?");
  const base = q === -1 ? path : path.slice(0, q);
  const query = q === -1 ? "" : path.slice(q);
  const short = base
    .split("/")
    .map((seg) => (seg && ID_SEGMENT.test(seg) ? ":id" : seg))
    .join("/");
  return short + (query.length > 16 ? "?…" : query);
}

/** `PATCH /api/todos/<uuid>/toggle` → `PATCH /api/todos/:id/toggle`; other names unchanged. */
export function shortRoute(name: string): string {
  const m = /^([A-Z]+) (\S+)$/.exec(name);
  return m ? `${m[1]} ${shortPath(m[2])}` : name;
}

/** How a step is named in the scene and lists: `addTodo()`, `<TodoList>`, `POST /api/todos`. */
export function displayName(sp: LiveSpan): string {
  switch (sp.kind) {
    case "fn":
    case "method":
    case "hook":
      return sp.name.endsWith(")") ? sp.name : `${sp.name}()`;
    case "component":
      return `<${sp.name}>`;
    case "fetch":
    case "request":
      return shortRoute(sp.name);
    default:
      return sp.name;
  }
}

export function spanDuration(sp: LiveSpan): number | null {
  return sp.end === undefined ? null : Math.max(0, sp.end - sp.start);
}
