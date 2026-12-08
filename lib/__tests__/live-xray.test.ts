// lib/__tests__/live-xray.test.ts
import { buildInteractions, displayName, interactionLabel, playbackSteps, shortPath, shortRoute } from "../live/trace";
import { layoutScene } from "../live/layout";
import { consumeFreeRun, consumeRun, getFreeRunsUsed, getRunsUsed, refundFreeRun, refundRun } from "../live/quota";
import { callPath, codeFocus, filesTouched, firstStepIn, parseSrc, pickerLabels, timeUntil } from "../live/inspect";
import { allowanceFor, freeRunsPerDay, liveSettings } from "../live/config";
import type { LiveInteraction, LiveRawEvent, LiveSpan } from "../live/types";

const TR = "a".repeat(32);

/**
 * A click on "Add todo": handleSubmit → addTodo → (TodoList render) → fetch
 * POST /api/todos/7/items, handled by an Express route that queries Postgres.
 */
function session(opts: { linked: boolean; serverClockAhead?: number }) {
  const browser: LiveRawEvent[] = [
    {
      k: "interaction", id: "it1", tr: TR, type: "click", t: 1000, url: "http://localhost:5173/",
      target: { tag: "button", text: "Add todo", src: "client/src/components/TodoForm.tsx:20" },
    },
    { k: "start", id: "b1", p: "it1", tr: TR, t: 1001, n: "handleSubmit", f: "client/src/components/TodoForm.tsx", l: 8, kd: "handler", side: "browser" },
    { k: "start", id: "b2", p: "b1", tr: TR, t: 1002, n: "addTodo", f: "client/src/hooks/useTodos.ts", l: 18, kd: "fn", side: "browser", a: { title: "Buy milk" } },
    { k: "start", id: "b3", p: "b2", tr: TR, t: 1003, n: "TodoList", f: "client/src/components/TodoList.tsx", l: 5, kd: "component", side: "browser" },
    { k: "end", id: "b3", tr: TR, t: 1003.5 },
    {
      k: "start", id: "b4", p: "b2", tr: TR, t: 1004, n: "POST /api/todos/7/items", kd: "fetch", side: "browser",
      http: { method: "POST", url: "http://localhost:5173/api/todos/7/items", path: "/api/todos/7/items", same: true },
      body: { title: "Buy milk" },
    },
    { k: "end", id: "b4", tr: TR, t: 1030, st: 201 },
    { k: "end", id: "b2", tr: TR, t: 1031, r: "Promise" },
    { k: "settle", id: "b2", tr: TR, v: { id: "1", title: "Buy milk" } },
    { k: "end", id: "b1", tr: TR, t: 1032 },
  ];
  const ahead = opts.serverClockAhead ?? 0;
  const tr = opts.linked ? TR : "b".repeat(32);
  const server: LiveRawEvent[] = [
    {
      k: "start", id: "s1", p: opts.linked ? "b4" : null, tr, t: 1010 + ahead, n: "POST /api/todos/7/items", kd: "request", side: "server", svc: "api",
      http: { method: "POST", path: "/api/todos/7/items", linked: opts.linked },
    },
    { k: "start", id: "s2", p: "s1", tr, t: 1011 + ahead, n: "POST /api/todos/:id/items", f: "server/index.js", l: 12, kd: "route", side: "server", svc: "api" },
    { k: "start", id: "s3", p: "s2", tr, t: 1012 + ahead, n: "insertTodo", f: "server/todos.js", l: 4, kd: "fn", side: "server", svc: "api" },
    { k: "start", id: "s4", p: "s3", tr, t: 1013 + ahead, n: "INSERT todos", kd: "db", side: "server", svc: "api", db: { system: "postgres", query: "insert into todos (title) values ($1)" } },
    { k: "end", id: "s4", tr, t: 1015 + ahead },
    { k: "end", id: "s3", tr, t: 1016 + ahead, r: { id: "1" } },
    { k: "end", id: "s2", tr, t: 1020 + ahead },
    { k: "end", id: "s1", tr, t: 1021 + ahead, st: 201 },
  ];
  return { browser, server };
}

function find(spans: LiveSpan[], id: string): LiveSpan | undefined {
  for (const sp of spans) {
    if (sp.id === id) return sp;
    const hit = find(sp.children, id);
    if (hit) return hit;
  }
  return undefined;
}

describe("buildInteractions", () => {
  it("nests the server request under the browser fetch that sent it (traceparent)", () => {
    const { browser, server } = session({ linked: true });
    const [it1] = buildInteractions(browser, server);
    expect(it1.id).toBe("it1");
    expect(it1.roots.map((r) => r.name)).toEqual(["handleSubmit"]);
    expect(find(it1.roots, "b4")!.children.map((c) => c.id)).toEqual(["s1"]);
    expect(it1.spanCount).toBe(8);
    expect(it1.serverSpanCount).toBe(4);
    expect(it1.files).toEqual(expect.arrayContaining(["client/src/hooks/useTodos.ts", "server/index.js", "server/todos.js"]));
    expect(interactionLabel(it1)).toBe('Click "Add todo"');
  });

  it("matches an unlinked request by method, path and time after correcting the server clock", () => {
    const { browser, server } = session({ linked: false, serverClockAhead: 5000 });
    const all = buildInteractions(browser, server, 5000);
    expect(all).toHaveLength(1);
    const req = find(all[0].roots, "s1")!;
    expect(req.parentId).toBe("b4");
    expect(req.start).toBe(1010);
    expect(all[0].serverSpanCount).toBe(4);
  });

  it("does not match when the clocks disagree, and shows the request on its own", () => {
    const { browser, server } = session({ linked: false, serverClockAhead: 5000 });
    const all = buildInteractions(browser, server, 0);
    expect(all.map((i) => i.type)).toEqual(["click", "server"]);
    expect(interactionLabel(all[1])).toBe("POST /api/todos/7/items");
  });

  it("attaches the HTML document request to the page load", () => {
    const browser: LiveRawEvent[] = [{ k: "interaction", id: "load1", tr: TR, type: "load", t: 2000, url: "http://localhost:3000/notes", target: { tag: "page", text: "/notes" } }];
    const server: LiveRawEvent[] = [
      { k: "start", id: "r1", p: null, tr: "c".repeat(32), t: 1900, n: "GET /notes", kd: "request", side: "server", http: { method: "GET", path: "/notes" } },
      { k: "end", id: "r1", t: 1950, st: 200 },
    ];
    const [load] = buildInteractions(browser, server);
    expect(load.roots.map((r) => r.id)).toEqual(["r1"]);
    expect(interactionLabel(load)).toBe("Page load /notes");
  });

  it("records what a returned promise resolved to", () => {
    const { browser, server } = session({ linked: true });
    const [it1] = buildInteractions(browser, server);
    const addTodo = find(it1.roots, "b2")!;
    expect(addTodo.returned).toBe("Promise");
    expect(addTodo.settled).toEqual({ ok: true, value: { id: "1", title: "Buy milk" } });
  });

  it("collects span errors and page errors on the interaction", () => {
    const { browser, server } = session({ linked: true });
    server.push({ k: "end", id: "s3", tr: TR, t: 1016, e: { name: "Error", message: "duplicate key" } });
    browser.push({ k: "error", tr: TR, message: "Unhandled rejection", source: "useTodos.ts" });
    const [it1] = buildInteractions(browser, server);
    expect(it1.errors).toEqual(["insertTodo: duplicate key", "Unhandled rejection (useTodos.ts)"]);
  });
});

describe("playbackSteps", () => {
  const { browser, server } = session({ linked: true });
  const [it1] = buildInteractions(browser, server);

  it("hides component renders unless asked, keeping callers linked", () => {
    const steps = playbackSteps(it1, { showRenders: false, showCallbacks: false });
    expect(steps.map((s) => s.span.id)).toEqual(["b1", "b2", "b4", "s1", "s2", "s3", "s4"]);
    const fetch = steps.find((s) => s.span.id === "b4")!;
    expect(steps[fetch.parent!].span.id).toBe("b2");
    expect(steps.find((s) => s.span.id === "s1")!.parent).toBe(fetch.index);
    expect(playbackSteps(it1, { showRenders: true, showCallbacks: false }).map((s) => s.span.id)).toContain("b3");
  });

  it("stops at maxSteps", () => {
    expect(playbackSteps(it1, { showRenders: true, showCallbacks: true, maxSteps: 3 })).toHaveLength(3);
  });
});

describe("labels", () => {
  it("replaces id-like path segments with :id", () => {
    expect(shortPath("/api/todos/32270070-6d56-40fe-a820-f9a5de6bd828/toggle")).toBe("/api/todos/:id/toggle");
    expect(shortPath("/users/42/posts?page=2")).toBe("/users/:id/posts?page=2");
    expect(shortPath("/files/5f3a9c0e1b2d4a6f8e7d")).toBe("/files/:id");
    expect(shortPath("/auth/callback-handler-for-github")).toBe("/auth/callback-handler-for-github");
    expect(shortPath("/search?q=a-rather-long-search-query")).toBe("/search?…");
  });

  it("names steps the way the scene shows them", () => {
    expect(shortRoute("PATCH /api/todos/123/toggle")).toBe("PATCH /api/todos/:id/toggle");
    expect(shortRoute("handleSubmit")).toBe("handleSubmit");
    const base = { id: "x", parentId: null, traceId: "", side: "browser" as const, service: "web", start: 0, hasReturn: false, children: [], depth: 0 };
    expect(displayName({ ...base, kind: "fn", name: "addTodo" })).toBe("addTodo()");
    expect(displayName({ ...base, kind: "component", name: "TodoList" })).toBe("<TodoList>");
    expect(displayName({ ...base, kind: "fetch", name: "GET /api/items/7" })).toBe("GET /api/items/:id");
    expect(displayName({ ...base, kind: "handler", name: "onClick on <button>" })).toBe("onClick on <button>");
  });
});

describe("layoutScene", () => {
  const { browser, server } = session({ linked: true });
  const [it1] = buildInteractions(browser, server);
  const steps = playbackSteps(it1, { showRenders: false, showCallbacks: false });
  const scene = layoutScene(steps, it1);

  it("orders zones along the request and steps each one further back", () => {
    expect(scene.zones.map((z) => z.kind)).toEqual(["browser", "network", "server", "data"]);
    for (let i = 1; i < scene.zones.length; i++) {
      expect(scene.zones[i].x0).toBeGreaterThan(scene.zones[i - 1].x1);
      expect((scene.zones[i].z0 + scene.zones[i].z1) / 2).toBeLessThan((scene.zones[i - 1].z0 + scene.zones[i - 1].z1) / 2);
    }
  });

  it("gives each step a function node and an edge from its caller", () => {
    expect(scene.stepFn).toHaveLength(steps.length);
    expect(scene.edges).toHaveLength(steps.length);
    expect(scene.edges[0].from).toEqual(scene.origin.position);
    steps.forEach((s, i) => {
      const fn = scene.fns.find((f) => f.key === scene.stepFn[i])!;
      expect(scene.edges[i].to).toEqual(fn.position);
      if (s.parent !== null) expect(scene.edges[i].from).toEqual(scene.fns.find((f) => f.key === scene.stepFn[s.parent!])!.position);
    });
    expect(scene.edges.map((e) => e.kind)).toEqual(["call", "call", "network", "network", "call", "call", "data"]);
  });

  it("uses one tile per file, :id paths for requests and a click origin", () => {
    const labels = scene.nodes.map((n) => n.label);
    expect(labels).toEqual(["TodoForm.tsx", "useTodos.ts", "POST /api/todos/:id/items", "POST /api/todos/:id/items", "index.js", "todos.js", "Postgres"]);
    expect(scene.fns.find((f) => f.label === "addTodo()")).toBeDefined();
    expect(scene.origin).toMatchObject({ label: "Click <button> Add todo", src: "client/src/components/TodoForm.tsx:20" });
  });

  it("keeps every node inside the bounds", () => {
    for (const p of [...scene.nodes.map((n) => n.position), ...scene.fns.map((f) => f.position)]) {
      for (let k = 0; k < 3; k++) {
        expect(p[k]).toBeGreaterThanOrEqual(scene.bounds.min[k]);
        expect(p[k]).toBeLessThanOrEqual(scene.bounds.max[k]);
      }
    }
  });
});

describe("daily runs", () => {
  it("counts runs per user and gives one back when starting failed", async () => {
    // In-memory store (no Redis), as in local development.
    const saved = process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_URL;
    try {
      const user = `test-${Date.now()}`;
      expect(await consumeRun(user, 2)).toMatchObject({ ok: true, used: 1 });
      expect(await consumeRun(user, 2)).toMatchObject({ ok: true, used: 2 });
      await refundRun(user);
      expect(await consumeRun(user, 2)).toMatchObject({ ok: true, used: 2 });
      expect(await consumeRun(user, 2)).toMatchObject({ ok: false, used: 3 });
      // A refused attempt isn't kept, so a later refund frees a real run.
      expect(await getRunsUsed(user)).toBe(2);
      await refundRun(user);
      expect(await consumeRun(user, 2)).toMatchObject({ ok: true, used: 2 });
    } finally {
      if (saved !== undefined) process.env.UPSTASH_REDIS_REST_URL = saved;
    }
  });

  it("gives a run back to the day it was counted on", async () => {
    const saved = process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_URL;
    try {
      const user = `test-day-${Date.now()}`;
      const run = await consumeRun(user, 1);
      expect(run).toMatchObject({ ok: true, used: 1, day: new Date().toISOString().slice(0, 10) });
      // A refund for another day leaves today's count alone.
      await refundRun(user, "2000-01-01");
      expect(await getRunsUsed(user)).toBe(1);
      await refundRun(user, run.day);
      expect(await getRunsUsed(user)).toBe(0);
    } finally {
      if (saved !== undefined) process.env.UPSTASH_REDIS_REST_URL = saved;
    }
  });

  it("shares one budget of free runs across the site and gives runs back", async () => {
    const saved = process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_URL;
    try {
      while ((await getFreeRunsUsed()) > 0) await refundFreeRun();
      expect(await consumeFreeRun(2)).toMatchObject({ ok: true, used: 1 });
      expect(await consumeFreeRun(2)).toMatchObject({ ok: true, used: 2 });
      expect(await consumeFreeRun(2)).toMatchObject({ ok: false, used: 3, limit: 2 });
      expect(await getFreeRunsUsed()).toBe(2);
      await refundFreeRun();
      expect(await getFreeRunsUsed()).toBe(1);
      const run = await consumeFreeRun(2);
      expect(run).toMatchObject({ ok: true, used: 2 });
      await refundFreeRun("2000-01-01");
      expect(await getFreeRunsUsed()).toBe(2);
      await refundFreeRun(run.day);
      expect(await getFreeRunsUsed()).toBe(1);
      await refundFreeRun();
      await refundFreeRun();
      expect(await getFreeRunsUsed()).toBe(0);
    } finally {
      if (saved !== undefined) process.env.UPSTASH_REDIS_REST_URL = saved;
    }
  });
});

describe("inspector helpers", () => {
  const { browser, server } = session({ linked: true });
  const [it1] = buildInteractions(browser, server);
  const steps = playbackSteps(it1, { showRenders: false, showCallbacks: false });
  const idx = (id: string) => steps.findIndex((s) => s.span.id === id);

  it("parses element source tags", () => {
    expect(parseSrc("client/src/components/TodoForm.tsx:20")).toEqual({ file: "client/src/components/TodoForm.tsx", line: 20 });
    expect(parseSrc("a/b.tsx:7:3")).toEqual({ file: "a/b.tsx", line: 7 });
    expect(parseSrc("no-line")).toBe(null);
    expect(parseSrc(null)).toBe(null);
  });

  it("builds the call path from the first call down to a step", () => {
    expect(callPath(steps, idx("s4")).map((s) => s.span.id)).toEqual(["b1", "b2", "b4", "s1", "s2", "s3", "s4"]);
    expect(callPath(steps, -1)).toEqual([]);
  });

  it("shows the right code for each kind of step", () => {
    expect(codeFocus(steps, -1, it1)).toEqual({ file: "client/src/components/TodoForm.tsx", line: 20 });
    expect(codeFocus(steps, idx("b2"), it1)).toEqual({ file: "client/src/hooks/useTodos.ts", line: 18 });
    // A fetch shows the code that made it; a request shows the handler that ran; a query the function that sent it.
    expect(codeFocus(steps, idx("b4"), it1)).toEqual({ file: "client/src/hooks/useTodos.ts", line: 18 });
    expect(codeFocus(steps, idx("s1"), it1)).toEqual({ file: "server/index.js", line: 12 });
    expect(codeFocus(steps, idx("s4"), it1)).toEqual({ file: "server/todos.js", line: 4 });
  });

  it("tells apart actions that read the same in the replay picker", () => {
    const fake = (id: string, start: number, text: string, type: LiveInteraction["type"] = "server"): LiveInteraction => ({
      id, traceId: id, type, start, end: start, target: { tag: "request", text }, roots: [], spanCount: 1, serverSpanCount: 1, errors: [], files: [],
    });
    const utc = (ms: number) => new Date(ms).toISOString().slice(11, 19);
    const t0 = Date.UTC(2026, 11, 6, 14, 1, 5);
    // Newest first, as the picker lists them.
    const labels = pickerLabels([fake("c", t0 + 9000, "GET /"), fake("b", t0 + 400, "GET /"), fake("x", t0 + 300, "Add todo", "click"), fake("a", t0, "GET /")], utc);
    expect(labels.get("x")).toBe('Click "Add todo"');
    expect(labels.get("a")).toBe("GET / · 14:01:05");
    expect(labels.get("b")).toBe("GET / · 14:01:05 (2)");
    expect(labels.get("c")).toBe("GET / · 14:01:14");
    // No timestamp: numbers alone keep them apart.
    const untimed = pickerLabels([fake("z", 0, "GET /"), fake("y", 0, "GET /")], utc);
    expect([untimed.get("z"), untimed.get("y")]).toEqual(["GET /", "GET / (2)"]);
  });

  it("lists the files a click touched, clicked element first", () => {
    expect(filesTouched(steps, it1)).toEqual(["client/src/components/TodoForm.tsx", "client/src/hooks/useTodos.ts", "server/index.js", "server/todos.js"]);
    expect(firstStepIn(steps, "server/todos.js")).toBe(idx("s3"));
    expect(firstStepIn(steps, "nowhere.ts")).toBe(-1);
  });

  it("formats the time until a reset", () => {
    const now = Date.parse("2026-12-06T18:00:00Z");
    expect(timeUntil("2026-12-07T00:00:00Z", now)).toBe("6h 0m");
    expect(timeUntil("2026-12-06T18:05:30Z", now)).toBe("6m");
    expect(timeUntil("2026-12-06T17:00:00Z", now)).toBe("0m");
  });
});

describe("run allowance", () => {
  const saved = { ...process.env };
  const LIVE_ENV = ["LIVE_RUNS_PER_DAY_FREE", "LIVE_RUNS_PER_DAY_PRO", "LIVE_RUNS_PER_DAY_FREE_TOTAL", "LIVE_MAX_SESSION_MS_FREE", "LIVE_MAX_SESSION_MS_PRO"];
  const settings = () => liveSettings();
  const now = new Date("2026-12-06T18:30:00Z");

  it("uses the chosen defaults and accepts 0 to make running Pro-only", () => {
    for (const k of LIVE_ENV) delete process.env[k];
    try {
      expect(settings()).toMatchObject({ runsPerDayFree: 1, runsPerDayPro: 10, runsPerDayFreeTotal: 100, maxSessionMsFree: 600000, maxSessionMsPro: 1800000 });
      expect(freeRunsPerDay(settings())).toBe(1);
      process.env.LIVE_RUNS_PER_DAY_FREE = "0";
      process.env.LIVE_RUNS_PER_DAY_PRO = "nonsense";
      expect(settings()).toMatchObject({ runsPerDayFree: 0, runsPerDayPro: 10 });
      process.env.LIVE_RUNS_PER_DAY_FREE = "1";
      process.env.LIVE_RUNS_PER_DAY_FREE_TOTAL = "0";
      expect(settings()).toMatchObject({ runsPerDayFree: 1, runsPerDayFreeTotal: 0 });
      expect(freeRunsPerDay(settings())).toBe(0);
    } finally {
      process.env = { ...saved };
    }
  });

  it("works out what each visitor can run", () => {
    for (const k of LIVE_ENV) delete process.env[k];
    try {
      const s = settings();
      const resetsAt = "2026-12-07T00:00:00.000Z";
      expect(allowanceFor({ signedIn: false, isPro: false, isAdmin: false, used: 0 }, s, now)).toEqual({ plan: "guest", runsPerDay: 1, runsLeft: null, maxSessionMinutes: 10, resetsAt, freePoolEmpty: false });
      expect(allowanceFor({ signedIn: true, isPro: false, isAdmin: false, used: 0 }, s, now)).toEqual({ plan: "free", runsPerDay: 1, runsLeft: 1, maxSessionMinutes: 10, resetsAt, freePoolEmpty: false });
      expect(allowanceFor({ signedIn: true, isPro: false, isAdmin: false, used: 3 }, s, now).runsLeft).toBe(0);
      expect(allowanceFor({ signedIn: true, isPro: true, isAdmin: false, used: 2 }, s, now)).toEqual({ plan: "pro", runsPerDay: 10, runsLeft: 8, maxSessionMinutes: 30, resetsAt, freePoolEmpty: false });
      expect(allowanceFor({ signedIn: true, isPro: true, isAdmin: true, used: 50 }, s, now)).toEqual({ plan: "admin", runsPerDay: null, runsLeft: null, maxSessionMinutes: 30, resetsAt, freePoolEmpty: false });
    } finally {
      process.env = { ...saved };
    }
  });

  it("closes free runs for the day once the site-wide budget is spent", () => {
    for (const k of LIVE_ENV) delete process.env[k];
    try {
      const s = settings();
      const free = { signedIn: true, isPro: false, isAdmin: false, used: 0 };
      const guest = { signedIn: false, isPro: false, isAdmin: false, used: 0 };
      expect(allowanceFor({ ...free, freeRunsUsedSitewide: 99 }, s, now)).toMatchObject({ plan: "free", runsLeft: 1, freePoolEmpty: false });
      expect(allowanceFor({ ...free, freeRunsUsedSitewide: 100 }, s, now)).toMatchObject({ plan: "free", runsPerDay: 1, runsLeft: 0, freePoolEmpty: true });
      expect(allowanceFor({ ...guest, freeRunsUsedSitewide: 100 }, s, now)).toMatchObject({ plan: "guest", runsLeft: null, freePoolEmpty: true });
      // Specialist and admin runs don't come out of the free budget.
      expect(allowanceFor({ signedIn: true, isPro: true, isAdmin: false, used: 2, freeRunsUsedSitewide: 100 }, s, now)).toMatchObject({ plan: "pro", runsLeft: 8, freePoolEmpty: false });
      expect(allowanceFor({ signedIn: true, isPro: false, isAdmin: true, used: 0, freeRunsUsedSitewide: 100 }, s, now)).toMatchObject({ plan: "admin", freePoolEmpty: false });
      // A budget of 0 makes running Specialist-only, rather than "used up for today".
      process.env.LIVE_RUNS_PER_DAY_FREE_TOTAL = "0";
      expect(allowanceFor(free, settings(), now)).toMatchObject({ plan: "free", runsPerDay: 0, runsLeft: 0, freePoolEmpty: false });
      expect(allowanceFor(guest, settings(), now)).toMatchObject({ plan: "guest", runsPerDay: 0, freePoolEmpty: false });
    } finally {
      process.env = { ...saved };
    }
  });
});
