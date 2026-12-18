"use strict";
// CodeAutopsy Live: server-side runtime, loaded into every Node process of the
// app through NODE_OPTIONS="--require .../node-preload.cjs".
//
// - Each incoming HTTP request gets a context (AsyncLocalStorage). If the browser
//   sent a `traceparent` header, the request is linked to that browser span.
// - Instrumented functions record spans inside that context. The request span is
//   only emitted once instrumented code actually runs, so dev-server plumbing
//   (proxies, static files) stays out of the trace.
// - Outgoing fetch / http requests and database socket writes (Postgres, MySQL,
//   Redis, MongoDB) become spans too.
// - Project files loaded with require() or import are instrumented on the fly.
// Events go to the CodeAutopsy collector on localhost.
(function () {
  const wt = (() => { try { return require("worker_threads"); } catch (e) { return null; } })();
  if (wt && !wt.isMainThread) return;
  if (globalThis.__CA && globalThis.__CA.real) return;
  if (process.env.CA_DISABLE === "1") return;

  const path = require("path");
  const http = require("http");
  const https = require("https");
  const net = require("net");
  const crypto = require("crypto");
  const { AsyncLocalStorage } = require("async_hooks");
  const Module = require("module");
  const { pathToFileURL, fileURLToPath } = require("url");

  const HOME = __dirname;
  const ROOT = path.resolve(process.env.CA_REPO_ROOT || process.cwd());
  const PORT = Number(process.env.CA_COLLECTOR_PORT || 4711);
  const TOKEN = process.env.CA_TOKEN || "";
  const SVC = process.env.CA_SERVICE || "server";
  const MAX_SPANS = 3000;
  const als = new AsyncLocalStorage();
  const origRequest = http.request;
  const stack = [];
  const SECRET = /pass(word)?|secret|token|api[-_]?key|authorization|cookie|session|credential|private[-_]?key/i;
  const SKIP_PATH = /^\/(_next\/(static|webpack-hmr|image|data)|__nextjs|@vite\/|@fs\/|@id\/|@react-refresh|__vite_ping|node_modules\/|favicon\.ico)|\.(js|mjs|css|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf)(\?|$)/;

  const INTERNAL_CLASSES = new Set([
    "Timeout", "Immediate", "Socket", "Server", "IncomingMessage", "ServerResponse", "ClientRequest", "Agent",
    "EventEmitter", "Readable", "Writable", "Duplex", "Transform", "PassThrough", "ChildProcess", "Worker",
    "Pool", "Client", "PrismaClient", "AbortController", "AbortSignal", "WebSocket", "TLSSocket",
  ]);
  const rid = (n) => crypto.randomBytes(n / 2).toString("hex");
  const now = () => Date.now();

  // ── Transport ──────────────────────────────────────────────────────────────
  let queue = [];
  let timer = null;
  function emit(ev) {
    queue.push(ev);
    if (queue.length > 8000) queue.splice(0, queue.length - 8000);
    if (!timer) {
      timer = setTimeout(flush, 120);
      if (timer.unref) timer.unref();
    }
  }
  function flush() {
    timer = null;
    if (!queue.length) return;
    const batch = queue;
    queue = [];
    let body;
    try { body = JSON.stringify({ svc: SVC, events: batch }); } catch (e) { return; }
    try {
      const req = origRequest({
        host: "127.0.0.1", port: PORT, method: "POST", path: "/ingest",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), "x-ca-token": TOKEN },
      });
      req.on("error", () => {});
      req.setTimeout(3000, () => req.destroy());
      req.end(body);
    } catch (e) { /* collector not reachable */ }
  }
  process.on("beforeExit", flush);

  // ── Serialisation ──────────────────────────────────────────────────────────
  function ser(v, d) {
    d = d || 0;
    const t = typeof v;
    if (v === null || t === "number" || t === "boolean") return v;
    if (t === "undefined") return "undefined";
    if (t === "string") return v.length > 160 ? v.slice(0, 160) + "…" : v;
    if (t === "bigint") return v.toString() + "n";
    if (t === "symbol") return v.toString();
    if (t === "function") return "ƒ " + (v.name || "anonymous");
    try {
      if (Buffer.isBuffer(v)) return "Buffer(" + v.length + " bytes)";
      if (v instanceof Date) return isNaN(v.getTime()) ? "Invalid Date" : v.toISOString();
      if (v instanceof Error) return { name: v.name, message: String(v.message).slice(0, 200) };
      if (v instanceof Promise) return "Promise";
      if (v.$$typeof) return "<" + ((v.type && (v.type.displayName || v.type.name)) || (typeof v.type === "string" ? v.type : "Component")) + " />";
      if (typeof v.method === "string" && (typeof v.url === "string" || v.nextUrl) && v.headers) {
        const u = v.nextUrl ? v.nextUrl.pathname : v.originalUrl || v.url;
        return "Request(" + v.method + " " + String(u).split("?")[0].slice(0, 120) + ")";
      }
      if (typeof v.setHeader === "function" && "statusCode" in v) return "Response";
      if (typeof Response !== "undefined" && v instanceof Response) return "Response(" + v.status + ")";
      if (typeof FormData !== "undefined" && v instanceof FormData) {
        const fd = {};
        let n0 = 0;
        v.forEach((val, key) => { if (n0++ < 12) fd[key] = SECRET.test(key) ? "[redacted]" : typeof val === "string" ? ser(val, d + 1) : "[file]"; });
        return fd;
      }
      const ctor = v.constructor && v.constructor.name;
      if (ctor && INTERNAL_CLASSES.has(ctor)) return ctor;
      if (v instanceof Map) return "Map(" + v.size + ")";
      if (v instanceof Set) return "Set(" + v.size + ")";
      if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return "Binary(" + v.byteLength + " bytes)";
      if (d >= 3) return Array.isArray(v) ? "[…" + v.length + "]" : "{…}";
      if (Array.isArray(v)) {
        const a = [];
        for (let i = 0; i < v.length && i < 8; i++) a.push(ser(v[i], d + 1));
        if (v.length > 8) a.push("… +" + (v.length - 8));
        return a;
      }
      const o = {};
      let n = 0;
      for (const k in v) {
        if (!Object.prototype.hasOwnProperty.call(v, k) || k.charAt(0) === "_") continue;
        if (n++ >= 12) { o["…"] = "more keys"; break; }
        o[k] = SECRET.test(k) ? "[redacted]" : ser(v[k], d + 1);
      }
      return o;
    } catch (e) {
      return "[unreadable]";
    }
  }

  // ── Request contexts ───────────────────────────────────────────────────────
  function cleanPath(url) {
    const [p, q] = String(url || "/").split("?");
    if (!q) return p;
    return p + "?" + q.split("&").slice(0, 8).map((kv) => {
      const [k, val] = kv.split("=");
      return k + "=" + (SECRET.test(k) ? "[redacted]" : String(val || "").slice(0, 40));
    }).join("&");
  }
  function makeCtx(req) {
    const tp = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/i.exec(String(req.headers && req.headers.traceparent || ""));
    return {
      tr: tp ? tp[1].toLowerCase() : rid(32),
      rp: tp ? tp[2].toLowerCase() : null,
      t0: now(),
      method: String(req.method || "GET").toUpperCase(),
      path: cleanPath(req.url),
      root: null,
      n: 0,
      ended: false,
      tEnd: 0,
      status: null,
    };
  }
  function ensureRoot(ctx) {
    if (ctx.root) return ctx.root;
    ctx.root = { id: rid(16), ctx, done: false };
    emit({
      k: "start", tr: ctx.tr, id: ctx.root.id, p: ctx.rp, kd: "request", side: "server", svc: SVC,
      n: ctx.method + " " + ctx.path.split("?")[0], t: ctx.t0,
      http: { method: ctx.method, path: ctx.path.split("?")[0], url: ctx.path, linked: !!ctx.rp },
    });
    if (ctx.ended) endRoot(ctx);
    return ctx.root;
  }
  function endRoot(ctx) {
    const root = ctx.root;
    if (!root || root.done) return;
    root.done = true;
    emit({ k: "end", tr: ctx.tr, id: root.id, t: ctx.tEnd || now(), st: ctx.status });
  }

  function patchServer(proto) {
    if (!proto || proto.__caPatched) return;
    const orig = proto.emit;
    proto.emit = function (type, req, res) {
      if (type !== "request" || !req || !res || typeof req.url !== "string" || SKIP_PATH.test(req.url)) {
        return orig.apply(this, arguments);
      }
      const ctx = makeCtx(req);
      const done = () => {
        if (ctx.ended) return;
        ctx.ended = true;
        ctx.tEnd = now();
        ctx.status = res.statusCode;
        endRoot(ctx);
      };
      res.once("finish", done);
      res.once("close", done);
      const self = this;
      const args = arguments;
      return als.run(ctx, () => orig.apply(self, args));
    };
    proto.__caPatched = true;
  }
  patchServer(http.Server.prototype);
  patchServer(https.Server.prototype);

  // ── Span API used by instrumented code ─────────────────────────────────────
  function top(ctx) {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].ctx === ctx) return stack[i];
    return null;
  }
  function removeFromStack(x) {
    const i = stack.lastIndexOf(x);
    if (i !== -1) stack.splice(i, 1);
  }
  function startSpan(ctx, fields) {
    if (ctx.n >= MAX_SPANS) return null;
    ctx.n++;
    const root = ensureRoot(ctx);
    const parent = top(ctx) || root;
    const sp = { id: rid(16), ctx, p: parent.id, done: false, ev: null };
    sp.ev = Object.assign({ k: "start", tr: ctx.tr, id: sp.id, p: sp.p, side: "server", svc: SVC, t: now() }, fields);
    emit(sp.ev);
    return sp;
  }
  function endSpan(sp, extra) {
    if (!sp || sp.done) return;
    sp.done = true;
    emit(Object.assign({ k: "end", tr: sp.ctx.tr, id: sp.id, t: now() }, extra || {}));
  }

  // Promises returned by traced functions: when traced code awaits one, record what it resolved to.
  const returnedPromises = new WeakMap();

  function makeHandle(file, meta) {
    return {
      e(i) {
        const ctx = als.getStore();
        if (!ctx) return 0;
        const m = meta[i] || ["anonymous", 0, "fn", []];
        const sp = startSpan(ctx, { f: file, n: m[0], l: m[1], kd: m[2] });
        if (!sp) return 0;
        sp.names = m[3];
        stack.push(sp);
        return sp;
      },
      a(sp, values) {
        if (!sp) return;
        const args = {};
        for (let i = 0; i < values.length && i < 8; i++) args[sp.names[i] || "arg" + i] = ser(values[i]);
        sp.ev.a = args;
      },
      l(sp) {
        if (!sp) return;
        removeFromStack(sp);
        if (sp.done) return;
        const extra = {};
        if (sp.hasR) extra.r = sp.r;
        if (sp.err) extra.e = sp.err;
        endSpan(sp, extra);
      },
      x(sp, err) {
        if (sp && !sp.err) sp.err = { name: (err && err.name) || "Error", message: String((err && err.message) || err).slice(0, 300) };
      },
      r(sp, v) {
        if (sp && !sp.done) {
          sp.r = ser(v);
          sp.hasR = true;
          if (v instanceof Promise) returnedPromises.set(v, sp);
        }
        return v;
      },
      s(sp, v) {
        if (sp) {
          removeFromStack(sp);
          sp.awaiting = v instanceof Promise ? returnedPromises.get(v) || null : null;
        }
        return v;
      },
      u(sp, v) {
        if (!sp) return v;
        const w = sp.awaiting;
        if (w) {
          sp.awaiting = null;
          emit(arguments.length > 1 ? { k: "settle", tr: w.ctx.tr, id: w.id, v: ser(v) } : { k: "settle", tr: w.ctx.tr, id: w.id, rej: 1 });
        }
        if (!sp.done && stack[stack.length - 1] !== sp) { removeFromStack(sp); stack.push(sp); }
        return v;
      },
    };
  }

  // Settings the app's code read that had no value: name, file and line only, once each.
  const envSeen = new Set();
  globalThis.__CA = {
    real: true,
    v: 1,
    m(file, meta, setHandle) {
      const h = makeHandle(file, meta);
      if (setHandle) setHandle(h);
      return h;
    },
    env(file, name, line) {
      const key = file + "|" + name;
      if (envSeen.has(key) || envSeen.size >= 300) return;
      envSeen.add(key);
      emit({ k: "env", n: String(name), f: file, l: line, side: "server", svc: SVC, t: now() });
    },
  };

  // ── Outgoing requests ──────────────────────────────────────────────────────
  function isCollector(host, port) {
    return (host === "127.0.0.1" || host === "localhost") && Number(port) === PORT;
  }
  function isLoopback(host) {
    return /^(localhost|127\.0\.0\.1|::1|\[::1\]|0\.0\.0\.0)$/.test(String(host || ""));
  }

  if (typeof globalThis.fetch === "function") {
    const origFetch = globalThis.fetch;
    globalThis.fetch = function (input, init) {
      const ctx = als.getStore();
      if (!ctx) return origFetch.apply(this, arguments);
      let u;
      try { u = new URL(typeof input === "string" ? input : input && input.url ? input.url : String(input)); } catch (e) { return origFetch.apply(this, arguments); }
      if (isCollector(u.hostname, u.port) || (isLoopback(u.hostname) && !ctx.root)) return origFetch.apply(this, arguments);
      const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
      const sp = startSpan(ctx, {
        kd: "fetch", n: method + " " + u.host + u.pathname,
        http: { method, url: u.origin + u.pathname, host: u.host, path: u.pathname },
      });
      if (!sp) return origFetch.apply(this, arguments);
      return origFetch.apply(this, arguments).then(
        (res) => { endSpan(sp, { st: res.status }); return res; },
        (err) => { endSpan(sp, { e: { name: (err && err.name) || "Error", message: String((err && err.message) || err).slice(0, 300) } }); throw err; },
      );
    };
  }

  function patchClient(mod, scheme) {
    const orig = mod.request;
    mod.request = function (a, b, c) {
      const ctx = als.getStore();
      let host = "", port = "", p = "/", method = "GET";
      try {
        if (typeof a === "string" || a instanceof URL) {
          const u = new URL(String(a));
          host = u.hostname; port = u.port; p = u.pathname;
          if (b && typeof b === "object") method = b.method || method;
        } else if (a && typeof a === "object") {
          host = a.hostname || a.host || "localhost"; port = a.port || ""; p = a.path || "/"; method = a.method || method;
        }
      } catch (e) { /* ignore */ }
      const req = orig.apply(this, arguments);
      if (!ctx || isCollector(host, port) || (isLoopback(host) && !ctx.root)) return req;
      method = String(method).toUpperCase();
      const shownHost = host + (port ? ":" + port : "");
      const sp = startSpan(ctx, {
        kd: "fetch", n: method + " " + shownHost + String(p).split("?")[0],
        http: { method, url: scheme + "://" + shownHost + String(p).split("?")[0], host: shownHost, path: String(p).split("?")[0] },
      });
      if (sp) {
        req.once("response", (res) => endSpan(sp, { st: res.statusCode }));
        req.once("error", (err) => endSpan(sp, { e: { name: err.name, message: String(err.message).slice(0, 300) } }));
      }
      return req;
    };
    mod.get = function () {
      const req = mod.request.apply(this, arguments);
      req.end();
      return req;
    };
  }
  patchClient(http, "http");
  patchClient(https, "https");

  // ── Database protocols (best effort, read-only sniffing of what is written) ──
  const DB_PORTS = { 5432: "postgres", 6543: "postgres", 3306: "mysql", 6379: "redis", 27017: "mongodb", 1433: "mssql" };
  function cstr(buf, start) {
    const end = buf.indexOf(0, start);
    return end === -1 ? null : { s: buf.toString("utf8", start, end), next: end + 1 };
  }
  function sniff(db, chunk) {
    if (!Buffer.isBuffer(chunk) && typeof chunk !== "string") return null;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    try {
      if (db === "postgres") {
        let off = 0;
        while (off + 5 <= buf.length) {
          const type = String.fromCharCode(buf[off]);
          const len = buf.readInt32BE(off + 1);
          if (len < 4) return null;
          if (type === "Q") { const q = cstr(buf, off + 5); return q && q.s; }
          if (type === "P") { const name = cstr(buf, off + 5); const q = name && cstr(buf, name.next); return q && q.s; }
          off += 1 + len;
        }
        return null;
      }
      if (db === "mysql") {
        if (buf.length > 5 && (buf[4] === 0x03 || buf[4] === 0x16)) return buf.toString("utf8", 5, Math.min(buf.length, 2000));
        return null;
      }
      if (db === "redis") {
        // RESP array: *N, then $len / value pairs. Show the command and its first argument.
        const s = buf.toString("utf8", 0, Math.min(buf.length, 400));
        if (s.charAt(0) !== "*") return null;
        const parts = s.split("\r\n").filter((x, i) => i % 2 === 0 && i > 0);
        return parts.length ? parts[0].toUpperCase() + (parts[1] ? " " + parts[1].slice(0, 60) : "") : null;
      }
      if (db === "mongodb") return buf.length > 16 ? "command" : null;
    } catch (e) {
      return null;
    }
    return null;
  }
  const origConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function () {
    try {
      const a = arguments[0];
      const port = Array.isArray(a) ? (a[0] && a[0].port) : typeof a === "object" && a ? a.port : a;
      if (DB_PORTS[Number(port)]) this.__caDb = DB_PORTS[Number(port)];
    } catch (e) { /* ignore */ }
    return origConnect.apply(this, arguments);
  };
  const origWrite = net.Socket.prototype.write;
  net.Socket.prototype.write = function (chunk) {
    if (this.__caDb) {
      const ctx = als.getStore();
      if (ctx && ctx.root) {
        const q = sniff(this.__caDb, chunk);
        if (q) {
          const label = { postgres: "Postgres", mysql: "MySQL", redis: "Redis", mongodb: "MongoDB", mssql: "SQL Server" }[this.__caDb] || this.__caDb;
          const sql = String(q).replace(/\s+/g, " ").trim();
          const sp = startSpan(ctx, { kd: "db", n: label + ": " + sql.slice(0, 60), db: { system: this.__caDb, query: sql.slice(0, 400) } });
          if (sp) this.once("data", () => endSpan(sp));
        }
      }
    }
    return origWrite.apply(this, arguments);
  };

  // ── Create React App ───────────────────────────────────────────────────────
  // react-scripts takes no build plugins, but it builds with its own webpack
  // config, loaded in this process: add the tracing loader to it as it loads.
  // The runner sets CA_CRA_WEBPACK (loader path and options) for CRA apps only.
  if (process.env.CA_CRA_WEBPACK) {
    let craOpts = null;
    try { craOpts = JSON.parse(process.env.CA_CRA_WEBPACK); } catch (e) { craOpts = null; }
    const CRA_CONFIG = /[\\/]react-scripts[\\/]config[\\/]webpack\.config(\.dev)?\.js$/;
    const patchCra = (config) => {
      if (!config || typeof config !== "object" || config.__caPatched) return config;
      try {
        config.module = config.module || {};
        config.module.rules = config.module.rules || [];
        config.module.rules.unshift({
          test: /\.(c|m)?(j|t)sx?$/,
          exclude: /[\\/](node_modules|\.codeautopsy)[\\/]/,
          enforce: "pre",
          use: [{ loader: craOpts.loaderPath, options: { repoRoot: craOpts.repoRoot, runtimeFile: craOpts.runtimeFile, transformPath: craOpts.transformPath } }],
        });
        // CRA refuses imports from outside src/; the tracing runtime sits beside the app.
        if (config.resolve && Array.isArray(config.resolve.plugins)) {
          config.resolve.plugins = config.resolve.plugins.filter((p) => !(p && p.constructor && p.constructor.name === "ModuleScopePlugin"));
        }
        Object.defineProperty(config, "__caPatched", { value: true });
      } catch (e) { /* build without tracing */ }
      return config;
    };
    if (craOpts && craOpts.loaderPath) {
      const origLoad = Module._load;
      Module._load = function (request, parent, isMain) {
        const out = origLoad.apply(this, arguments);
        if (!/webpack\.config/.test(String(request))) return out;
        let file = "";
        try { file = Module._resolveFilename(request, parent, isMain); } catch (e) { return out; }
        if (!CRA_CONFIG.test(file)) return out;
        if (typeof out === "function") {
          // react-scripts 2.1+: a factory, configFactory("development").
          if (out.__caWrapped) return out;
          const wrapped = function () { return patchCra(out.apply(this, arguments)); };
          Object.defineProperty(wrapped, "__caWrapped", { value: true });
          if (require.cache[file]) require.cache[file].exports = wrapped;
          return wrapped;
        }
        return patchCra(out); // react-scripts 1/2.0: the config object itself
      };
    }
  }

  // ── Instrument project files loaded by Node itself ─────────────────────────
  let transform = null;
  function getTransform() {
    if (transform === null) {
      try { transform = require(path.join(HOME, "transform.cjs")); } catch (e) { transform = false; }
    }
    return transform;
  }
  const origCompile = Module.prototype._compile;
  Module.prototype._compile = function (content, filename) {
    if (typeof content === "string" && filename && filename.startsWith(ROOT + path.sep)) {
      const tr = getTransform();
      if (tr && tr.shouldInstrument(filename, ROOT)) {
        try {
          const out = tr.transformCode(content, filename, { repoRoot: ROOT, moduleKind: "cjs" });
          if (out) content = out.code;
        } catch (e) { /* keep original */ }
      }
    }
    return origCompile.call(this, content, filename);
  };
  // ES modules. In-thread hooks (Node 22.15+) where possible: hooks registered with
  // Module.register run on a separate thread, and errors coming back from it (a
  // missing optional module, say) are no longer native errors to the app. pnpm 11
  // checks exactly that when it looks for an optional .pnpmfile.mjs, so every
  // `pnpm run dev` failed with "Error during pnpmfile execution".
  const instrumentEsm = (url, result) => {
    if (!url.startsWith("file:") || result.source == null) return result;
    if (result.format !== "module" && result.format !== "module-typescript") return result;
    let file;
    try { file = fileURLToPath(url); } catch (e) { return result; }
    const tr = getTransform();
    if (!tr || !tr.shouldInstrument(file, ROOT)) return result;
    try {
      const source = typeof result.source === "string" ? result.source : Buffer.from(result.source).toString("utf8");
      const out = tr.transformCode(source, file, { repoRoot: ROOT, moduleKind: "esm" });
      if (out) return { ...result, source: out.code };
    } catch (e) { /* keep the original source */ }
    return result;
  };
  if (typeof Module.registerHooks === "function") {
    try {
      Module.registerHooks({ load: (url, context, nextLoad) => instrumentEsm(url, nextLoad(url, context)) });
    } catch (e) { /* ESM files run uninstrumented */ }
  } else if (typeof Module.register === "function") {
    try {
      Module.register(pathToFileURL(path.join(HOME, "esm-hooks.mjs")).href, {
        data: { root: ROOT, transform: path.join(HOME, "transform.cjs") },
      });
    } catch (e) { /* older Node: ESM files run uninstrumented */ }
  }
})();
