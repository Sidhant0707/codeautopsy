// lib/__tests__/live-xray.test.ts
import { buildInteractions, displayName, interactionLabel, playbackSteps, shortPath, shortRoute } from "../live/trace";
import { layoutScene } from "../live/layout";
import { consumeRun, refundRun } from "../live/quota";
import type { LiveRawEvent, LiveSpan } from "../live/types";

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
    } finally {
      if (saved !== undefined) process.env.UPSTASH_REDIS_REST_URL = saved;
    }
  });
});
