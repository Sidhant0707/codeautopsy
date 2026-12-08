/* CodeAutopsy Live runtime.
 *
 * Copied into apps running in a CodeAutopsy sandbox (as .codeautopsy/rt.js) and
 * imported first by every instrumented file. In the browser it records which
 * instrumented functions run after a click / submit / key press, the requests
 * they make, and sends everything to the CodeAutopsy page that embeds the app
 * (window.parent) with postMessage. On the server the runtime comes from
 * node-preload.cjs instead; this file then does nothing.
 *
 * Plain script with no import/export so it works as an ES module and as CommonJS.
 */
(function () {
  "use strict";
  var G = typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : this;
  if (!G || (G.__CA && G.__CA.real)) return;
  var isBrowser = typeof window !== "undefined" && typeof document !== "undefined" && typeof window.addEventListener === "function";
  if (!isBrowser) return; // server: node-preload.cjs installs the runtime; edge: no tracing

  var CFG = /*CA_CONFIG*/{}/*CA_CONFIG_END*/;
  var MAX_SPANS = CFG.maxSpans || 3000;
  var VERSION = 1;
  var _setTimeout = window.setTimeout.bind(window);
  var _post = function (msg) {
    try {
      if (window.parent && window.parent !== window) window.parent.postMessage(msg, CFG.parentOrigin || "*");
    } catch (e) { /* ignore */ }
  };
  var perf = window.performance;
  var now = function () { return perf && perf.now ? perf.timeOrigin + perf.now() : Date.now(); };
  var cryptoObj = window.crypto;
  function rid(len) {
    var out = "";
    if (cryptoObj && cryptoObj.getRandomValues) {
      var a = new Uint8Array(len / 2);
      cryptoObj.getRandomValues(a);
      for (var i = 0; i < a.length; i++) out += (a[i] < 16 ? "0" : "") + a[i].toString(16);
      return out;
    }
    while (out.length < len) out += Math.floor(Math.random() * 16).toString(16);
    return out;
  }

  // ── Serialisation (small, safe previews of values) ───────────────────────────
  var SECRET = /pass(word)?|secret|token|api[-_]?key|authorization|cookie|session|credential|private[-_]?key/i;
  function ser(v, d) {
    d = d || 0;
    var t = typeof v;
    if (v === null || t === "number" || t === "boolean") return v;
    if (t === "undefined") return "undefined";
    if (t === "string") return v.length > 160 ? v.slice(0, 160) + "…" : v;
    if (t === "bigint") return v.toString() + "n";
    if (t === "symbol") return v.toString();
    if (t === "function") return "ƒ " + (v.name || "anonymous");
    try {
      if (typeof Element !== "undefined" && v instanceof Element) return "<" + v.tagName.toLowerCase() + ">";
      if (typeof Node !== "undefined" && v instanceof Node) return "[Node]";
      if (v === window) return "[Window]";
      if (v.$$typeof) {
        var ty = v.type;
        return "<" + (typeof ty === "string" ? ty : (ty && (ty.displayName || ty.name)) || "Component") + " />";
      }
      if (typeof Event !== "undefined" && v instanceof Event) return "Event(" + v.type + ")";
      if (v.nativeEvent && typeof v.type === "string") return "Event(" + v.type + ")";
      if (v instanceof Date) return isNaN(v.getTime()) ? "Invalid Date" : v.toISOString();
      if (v instanceof Error) return { name: v.name, message: String(v.message).slice(0, 200) };
      if (typeof Promise !== "undefined" && v instanceof Promise) return "Promise";
      if (typeof Response !== "undefined" && v instanceof Response) return "Response(" + v.status + ")";
      if (typeof Request !== "undefined" && v instanceof Request) return "Request(" + v.method + " " + v.url + ")";
      if (typeof FormData !== "undefined" && v instanceof FormData) {
        var fd = {}, n0 = 0;
        v.forEach(function (val, key) { if (n0++ < 12) fd[key] = SECRET.test(key) ? "[redacted]" : typeof val === "string" ? ser(val, d + 1) : "[file]"; });
        return fd;
      }
      if (v instanceof Map) return "Map(" + v.size + ")";
      if (v instanceof Set) return "Set(" + v.size + ")";
      if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return "Binary(" + v.byteLength + " bytes)";
      if (d >= 3) return Array.isArray(v) ? "[…" + v.length + "]" : "{…}";
      if (Array.isArray(v)) {
        var arr = [];
        for (var i = 0; i < v.length && i < 8; i++) arr.push(ser(v[i], d + 1));
        if (v.length > 8) arr.push("… +" + (v.length - 8));
        return arr;
      }
      var o = {}, n = 0;
      for (var k in v) {
        if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
        if (n++ >= 12) { o["…"] = "more keys"; break; }
        o[k] = SECRET.test(k) ? "[redacted]" : ser(v[k], d + 1);
      }
      return o;
    } catch (e) {
      return "[unreadable]";
    }
  }

  // ── Event queue → parent window ──────────────────────────────────────────────
  var queue = [];
  var flushScheduled = false;
  function emit(ev) {
    queue.push(ev);
    if (queue.length > 5000) queue.splice(0, queue.length - 5000);
    if (!flushScheduled) { flushScheduled = true; _setTimeout(flush, 80); }
  }
  function flush() {
    flushScheduled = false;
    if (!queue.length) return;
    var batch = queue;
    queue = [];
    for (var i = 0; i < batch.length; i++) batch[i]._s = 1;
    _post({ __ca: VERSION, events: batch });
  }

  // ── Interactions ─────────────────────────────────────────────────────────────
  // An interaction is one user action (click, submit, Enter, typing) or the page
  // load. Spans started while it is "open" (during the event dispatch, plus a
  // short grace period after its last span) belong to it; later async work stays
  // attached through the parent chain.
  var stack = [];
  var cur = null;
  var pageLoad = null;

  function isOpen(it) { return !!it && (it.open || now() - it.last < 40); }
  function activeInteraction() {
    if (cur && isOpen(cur)) return cur;
    if (pageLoad && isOpen(pageLoad)) return pageLoad;
    return null;
  }
  function top() { return stack.length ? stack[stack.length - 1] : null; }
  function removeFromStack(x) {
    var i = stack.lastIndexOf(x);
    if (i !== -1) stack.splice(i, 1);
  }

  function startInteraction(type, target, extra) {
    if (pageLoad) pageLoad.open = false;
    var it = { tr: rid(32), id: rid(16), type: type, t0: now(), last: now(), n: 0, open: true, el: target };
    cur = it;
    var ev = { k: "interaction", tr: it.tr, id: it.id, type: type, t: it.t0, target: describe(target), url: location.href };
    if (extra) for (var key in extra) ev[key] = extra[key];
    emit(ev);
    _setTimeout(function () { it.open = false; }, 0);
    return it;
  }

  function describe(el) {
    if (!el || el.nodeType !== 1) return { tag: "document", text: document.title || location.pathname };
    var main = el.closest ? el.closest("button,a,input,select,textarea,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=switch],[onclick]") || el : el;
    var src = main.getAttribute("data-ca-src");
    if (!src && el.closest) {
      var holder = el.closest("[data-ca-src]");
      if (holder) src = holder.getAttribute("data-ca-src");
    }
    var tag = main.tagName.toLowerCase();
    var text;
    if (tag === "input" || tag === "textarea" || tag === "select") {
      text = main.getAttribute("aria-label") || main.getAttribute("placeholder") || main.getAttribute("name") || main.getAttribute("type") || tag;
    } else {
      text = main.getAttribute("aria-label") || main.getAttribute("title") || main.innerText || main.textContent || "";
    }
    text = String(text).replace(/\s+/g, " ").trim().slice(0, 60);
    var r = main.getBoundingClientRect ? main.getBoundingClientRect() : { x: 0, y: 0, width: 0, height: 0 };
    return { tag: tag, text: text, src: src || null, id: main.id || null, type: main.getAttribute("type") || null, rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] };
  }

  // ── Span API used by instrumented code ───────────────────────────────────────
  // Promises returned by traced functions, so that when traced code awaits one
  // we can record what it resolved to (no .then handlers are attached).
  var returnedPromises = typeof WeakMap === "function" ? new WeakMap() : null;
  function isPromise(v) { return typeof Promise === "function" && v instanceof Promise; }

  function makeHandle(file, meta) {
    return {
      e: function (i) {
        var parent = top();
        var it = parent ? parent.it : activeInteraction();
        if (!it || it.n >= MAX_SPANS) return 0;
        it.n++;
        var m = meta[i] || ["anonymous", 0, "fn", []];
        var sp = { id: rid(16), it: it, p: parent ? parent.id : it.id, names: m[3], ev: null, done: false };
        sp.ev = { k: "start", tr: it.tr, id: sp.id, p: sp.p, f: file, n: m[0], l: m[1], kd: m[2], t: now(), side: "browser", svc: CFG.svc || "web" };
        emit(sp.ev);
        stack.push(sp);
        return sp;
      },
      a: function (sp, values) {
        if (!sp) return;
        var args = {};
        for (var i = 0; i < values.length && i < 8; i++) args[sp.names[i] || "arg" + i] = ser(values[i]);
        if (!sp.ev._s) sp.ev.a = args;
        else emit({ k: "args", tr: sp.it.tr, id: sp.id, a: args });
      },
      l: function (sp) {
        if (!sp) return;
        removeFromStack(sp);
        if (sp.done) return;
        sp.done = true;
        sp.it.last = now();
        var ev = { k: "end", tr: sp.it.tr, id: sp.id, t: sp.it.last };
        if (sp.hasR) ev.r = sp.r;
        if (sp.err) ev.e = sp.err;
        emit(ev);
      },
      x: function (sp, err) {
        if (sp && !sp.err) sp.err = { name: (err && err.name) || "Error", message: String((err && err.message) || err).slice(0, 300) };
      },
      r: function (sp, v) {
        if (sp && !sp.done) {
          sp.r = ser(v);
          sp.hasR = true;
          if (returnedPromises && isPromise(v)) returnedPromises.set(v, sp);
        }
        return v;
      },
      s: function (sp, v) {
        if (sp) {
          removeFromStack(sp);
          sp.waits = (sp.waits || 0) + 1;
          sp.awaiting = returnedPromises && isPromise(v) ? returnedPromises.get(v) || null : null;
        }
        return v;
      },
      u: function (sp, v) {
        if (!sp) return v;
        var w = sp.awaiting;
        if (w) {
          sp.awaiting = null;
          // Called with a value after a successful await, without one in a catch block.
          emit(arguments.length > 1 ? { k: "settle", tr: w.it.tr, id: w.id, v: ser(v) } : { k: "settle", tr: w.it.tr, id: w.id, rej: 1 });
        }
        if (!sp.done && top() !== sp) { removeFromStack(sp); stack.push(sp); }
        return v;
      },
    };
  }

  // Settings the app's code read that had no value: name, file and line only, once each.
  var envSeen = {};
  var envCount = 0;
  var runtime = {
    real: true,
    v: VERSION,
    m: function (file, meta, setHandle) {
      var h = makeHandle(file, meta);
      if (setHandle) setHandle(h);
      return h;
    },
    env: function (file, name, line) {
      var key = file + "|" + name;
      if (envSeen[key] || envCount >= 300) return;
      envSeen[key] = 1;
      envCount++;
      emit({ k: "env", n: String(name), f: file, l: line, side: "browser", svc: CFG.svc || "web", t: now() });
    },
  };
  G.__CA = runtime;

  // ── Keep the trace across timers and promise callbacks ───────────────────────
  function capture() {
    var sp = top();
    if (sp) return sp;
    var it = activeInteraction();
    return it ? { it: it, id: it.id, marker: true } : null;
  }
  function bind(fn) {
    if (typeof fn !== "function") return fn;
    var ctx = capture();
    if (!ctx) return fn;
    return function () {
      stack.push(ctx);
      try { return fn.apply(this, arguments); } finally { removeFromStack(ctx); }
    };
  }
  window.setTimeout = function (fn, delay) {
    if (typeof fn === "function" && (delay || 0) <= 3000) {
      var args = Array.prototype.slice.call(arguments);
      args[0] = bind(fn);
      return _setTimeout.apply(window, args);
    }
    return _setTimeout.apply(window, arguments);
  };
  if (window.requestAnimationFrame) {
    var _raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = function (fn) { return _raf(bind(fn)); };
  }
  if (window.queueMicrotask) {
    var _qm = window.queueMicrotask.bind(window);
    window.queueMicrotask = function (fn) { return _qm(bind(fn)); };
  }
  if (typeof Promise !== "undefined" && Promise.prototype.then) {
    var _then = Promise.prototype.then;
    Promise.prototype.then = function (a, b) {
      if (!stack.length && !activeInteraction()) return _then.call(this, a, b);
      return _then.call(this, bind(a), bind(b));
    };
  }

  // ── Network: fetch, XMLHttpRequest, WebSocket ────────────────────────────────
  var LOCAL = /^(https?|wss?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::(\d+))?(\/[^]*)?$/i;
  var pageIsLocal = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/.test(location.hostname);
  function rewriteUrl(url) {
    if (!CFG.hostPattern || pageIsLocal || typeof url !== "string") return url;
    var m = LOCAL.exec(url);
    if (!m) return url;
    var scheme = m[1].toLowerCase();
    var secure = CFG.https !== false;
    var proto = scheme.indexOf("ws") === 0 ? (secure ? "wss" : "ws") : secure ? "https" : "http";
    var port = m[3] || (scheme === "https" || scheme === "wss" ? "443" : "80");
    return proto + "://" + CFG.hostPattern.replace("{port}", port) + (m[4] || "/");
  }
  var INTERNAL = /\/(_next\/(static|webpack-hmr|image)|__nextjs|@vite\/|@react-refresh|@fs\/|@id\/|__vite_ping|node_modules\/\.vite\/)|\.hot-update\.|\.map(\?|$)/;
  function absolute(url) {
    try { return new URL(url, location.href); } catch (e) { return null; }
  }
  function cleanUrl(u) {
    var q = [];
    u.searchParams.forEach(function (val, key) { q.push(key + "=" + (SECRET.test(key) ? "[redacted]" : val.slice(0, 40))); });
    return u.origin + u.pathname + (q.length ? "?" + q.join("&") : "");
  }
  function bodyPreview(body) {
    if (body == null) return undefined;
    if (typeof body === "string") {
      try { return ser(JSON.parse(body)); } catch (e) { return body.slice(0, 300); }
    }
    return ser(body);
  }
  function startNet(kind, method, abs) {
    var parent = top();
    var it = parent ? parent.it : activeInteraction();
    if (!it || it.n >= MAX_SPANS) return null;
    it.n++;
    var sp = { id: rid(16), it: it, p: parent ? parent.id : it.id };
    var same = abs.origin === location.origin;
    sp.ev = {
      k: "start", tr: it.tr, id: sp.id, p: sp.p, kd: kind, side: "browser", svc: CFG.svc || "web",
      n: method + " " + (same ? abs.pathname : abs.host + abs.pathname), t: now(),
      http: { method: method, url: cleanUrl(abs), path: abs.pathname, host: abs.host, same: same },
    };
    emit(sp.ev);
    return sp;
  }
  function endNet(sp, status, err) {
    if (!sp || sp.done) return;
    sp.done = true;
    sp.it.last = now();
    var ev = { k: "end", tr: sp.it.tr, id: sp.id, t: sp.it.last };
    if (status != null) ev.st = status;
    if (err) ev.e = { name: err.name || "Error", message: String(err.message || err).slice(0, 300) };
    emit(ev);
  }
  function traceparent(sp) { return "00-" + sp.it.tr + "-" + sp.id + "-01"; }

  if (window.fetch) {
    var _fetch = window.fetch;
    window.fetch = function (input, init) {
      var isReq = typeof Request !== "undefined" && input instanceof Request;
      var url = isReq ? input.url : String(input && input.href ? input.href : input);
      var target = rewriteUrl(url);
      if (target !== url) {
        input = isReq ? new Request(target, input) : target;
        url = target;
      }
      var abs = absolute(url);
      if (!abs || INTERNAL.test(abs.pathname)) return _fetch.call(this, input, init);
      var method = String((init && init.method) || (isReq && input.method) || "GET").toUpperCase();
      var sp = startNet("fetch", method, abs);
      if (!sp) return _fetch.call(this, input, init);
      sp.ev.body = bodyPreview(init && init.body);
      try {
        var hdrs = new Headers((init && init.headers) || (isReq ? input.headers : undefined));
        if (hdrs.has("next-action")) {
          sp.ev.n = "Server action (" + method + " " + abs.pathname + ")";
          sp.ev.http.action = true;
        }
      } catch (e) { /* ignore */ }
      if (abs.origin === location.origin) {
        try {
          var headers = new Headers((init && init.headers) || (isReq ? input.headers : undefined));
          if (!headers.has("traceparent")) headers.set("traceparent", traceparent(sp));
          init = Object.assign({}, init || {}, { headers: headers });
        } catch (e) { /* leave headers alone */ }
      }
      var p = _fetch.call(this, input, init);
      _then.call(p, function (res) {
        endNet(sp, res.status);
        try {
          var ct = res.headers.get("content-type") || "";
          var len = Number(res.headers.get("content-length") || 0);
          if (/json|text/.test(ct) && len < 20000) {
            _then.call(res.clone().text(), function (txt) {
              var body;
              try { body = ser(JSON.parse(txt)); } catch (e) { body = txt.slice(0, 400); }
              emit({ k: "resp", tr: sp.it.tr, id: sp.id, body: body });
            }, function () {});
          }
        } catch (e) { /* ignore */ }
      }, function (err) { endNet(sp, null, err); });
      return p;
    };
  }

  if (window.XMLHttpRequest) {
    var XP = XMLHttpRequest.prototype;
    var _open = XP.open, _send = XP.send;
    XP.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      args[1] = rewriteUrl(String(url));
      this.__ca = { method: String(method || "GET").toUpperCase(), url: args[1] };
      return _open.apply(this, args);
    };
    XP.send = function (body) {
      var info = this.__ca;
      var abs = info && absolute(info.url);
      if (abs && !INTERNAL.test(abs.pathname)) {
        var sp = startNet("fetch", info.method, abs);
        if (sp) {
          sp.ev.body = bodyPreview(body);
          if (abs.origin === location.origin) { try { this.setRequestHeader("traceparent", traceparent(sp)); } catch (e) { /* ignore */ } }
          var xhr = this;
          xhr.addEventListener("loadend", function () { endNet(sp, xhr.status || null, xhr.status ? null : { name: "NetworkError", message: "Request failed" }); });
        }
      }
      return _send.apply(this, arguments);
    };
  }

  if (window.WebSocket && CFG.hostPattern) {
    var _WS = window.WebSocket;
    var WS = function (url, protocols) {
      var u = rewriteUrl(String(url));
      return protocols === undefined ? new _WS(u) : new _WS(u, protocols);
    };
    WS.prototype = _WS.prototype;
    WS.CONNECTING = 0; WS.OPEN = 1; WS.CLOSING = 2; WS.CLOSED = 3;
    window.WebSocket = WS;
  }

  // ── Errors outside instrumented code ─────────────────────────────────────────
  window.addEventListener("error", function (ev) {
    var it = activeInteraction() || (cur && now() - cur.last < 2000 ? cur : null);
    emit({ k: "error", tr: it ? it.tr : null, message: String(ev.message || "Error").slice(0, 300), source: ev.filename ? String(ev.filename).split("?")[0] + ":" + ev.lineno : null, t: now() });
  });
  window.addEventListener("unhandledrejection", function (ev) {
    var r = ev.reason;
    var it = activeInteraction() || (cur && now() - cur.last < 2000 ? cur : null);
    emit({ k: "error", tr: it ? it.tr : null, message: String((r && r.message) || r || "Unhandled rejection").slice(0, 300), t: now() });
  });

  // ── Inspect mode: hover shows the JSX file:line, click picks it ──────────────
  var inspect = { on: false, box: null, label: null, el: null };
  function ensureOverlay() {
    if (inspect.box) return;
    var box = document.createElement("div");
    box.setAttribute("data-codeautopsy", "overlay");
    box.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #a78bfa;background:rgba(167,139,250,.14);border-radius:4px;transition:all 60ms linear;display:none";
    var label = document.createElement("div");
    label.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;background:#1e1b4b;color:#e0e7ff;font:12px/1.4 ui-monospace,monospace;padding:3px 7px;border-radius:4px;display:none;max-width:70vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
    document.documentElement.appendChild(box);
    document.documentElement.appendChild(label);
    inspect.box = box;
    inspect.label = label;
  }
  function inspectTarget(el) {
    if (!el || el.nodeType !== 1) return null;
    return (el.closest && el.closest("[data-ca-src]")) || el;
  }
  window.addEventListener("mousemove", function (ev) {
    if (!inspect.on) return;
    var el = inspectTarget(ev.target);
    if (!el || el === inspect.el) return;
    inspect.el = el;
    ensureOverlay();
    var r = el.getBoundingClientRect();
    var b = inspect.box.style, l = inspect.label.style;
    b.display = "block"; b.left = r.left + "px"; b.top = r.top + "px"; b.width = r.width + "px"; b.height = r.height + "px";
    inspect.label.textContent = (el.getAttribute("data-ca-src") || "no source tag") + "  <" + el.tagName.toLowerCase() + ">";
    l.display = "block"; l.left = Math.max(4, r.left) + "px"; l.top = (r.top > 26 ? r.top - 24 : r.bottom + 4) + "px";
  }, true);
  function stopIfInspecting(ev) {
    if (!inspect.on) return false;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    return true;
  }
  window.addEventListener("click", function (ev) {
    if (!stopIfInspecting(ev)) return;
    emit({ k: "inspect", target: describe(inspectTarget(ev.target)), t: now() });
  }, true);
  ["mousedown", "mouseup", "pointerdown", "pointerup", "submit"].forEach(function (type) {
    window.addEventListener(type, stopIfInspecting, true);
  });
  function setInspect(on) {
    inspect.on = !!on;
    inspect.el = null;
    if (!on && inspect.box) { inspect.box.style.display = "none"; inspect.label.style.display = "none"; }
  }

  // ── User actions start interactions ──────────────────────────────────────────
  window.addEventListener("click", function (ev) {
    if (inspect.on || !ev.isTrusted) return;
    // Pressing Enter in a form makes the browser "click" its submit button: that's part of the key press.
    if (cur && cur.open && cur.type === "key") return;
    startInteraction("click", ev.target);
  }, true);
  window.addEventListener("submit", function (ev) {
    if (inspect.on) return;
    if (cur && cur.open) return; // the click that submitted the form already started one
    startInteraction("submit", ev.target);
  }, true);
  window.addEventListener("change", function (ev) {
    var tg = ev.target;
    if (!tg || inspect.on) return;
    var tag = tg.tagName && tg.tagName.toLowerCase();
    if (tag === "select" || tg.type === "checkbox" || tg.type === "radio" || tg.type === "file" || tg.type === "range") {
      if (cur && cur.open) return;
      startInteraction("change", tg);
    }
  }, true);
  window.addEventListener("keydown", function (ev) {
    if (inspect.on || !ev.isTrusted || ev.key !== "Enter" || ev.isComposing) return;
    startInteraction("key", ev.target, { key: "Enter" });
  }, true);
  window.addEventListener("input", function (ev) {
    var tg = ev.target;
    if (inspect.on || !tg || tg.type === "password") return;
    if (/^(checkbox|radio|file|range|submit|button|color)$/.test(tg.type || "") || (cur && cur.open)) return; // part of a click/change
    // Typing: one interaction per field, merged while the user keeps typing.
    if (cur && cur.type === "input" && cur.el === tg && now() - cur.t0 < 4000) {
      cur.open = true;
      cur.last = now();
      _setTimeout(function (it) { it.open = false; }, 0, cur);
      return;
    }
    startInteraction("input", tg);
  }, true);

  // ── Location + commands from the CodeAutopsy page ────────────────────────────
  function sendLocation() { emit({ k: "location", url: location.href, title: document.title }); }
  ["pushState", "replaceState"].forEach(function (name) {
    var orig = history[name];
    history[name] = function () {
      var out = orig.apply(this, arguments);
      _setTimeout(sendLocation, 0);
      return out;
    };
  });
  window.addEventListener("popstate", sendLocation);
  window.addEventListener("hashchange", sendLocation);
  window.addEventListener("message", function (ev) {
    var msg = ev.data;
    if (!msg || msg.__ca !== VERSION || !msg.cmd) return;
    if (CFG.parentOrigin && ev.origin !== CFG.parentOrigin) return;
    switch (msg.cmd) {
      case "inspect": setInspect(msg.on); break;
      case "back": history.back(); break;
      case "forward": history.forward(); break;
      case "reload": location.reload(); break;
      case "navigate":
        if (typeof msg.path === "string" && msg.path.charAt(0) === "/" && msg.path.charAt(1) !== "/") location.assign(msg.path);
        break;
      case "ping": emit({ k: "hello", url: location.href, title: document.title, v: VERSION }); break;
    }
  });

  // The page load counts as an interaction too (closed after 4 s or the first action).
  pageLoad = { tr: rid(32), id: rid(16), type: "load", t0: now(), last: now(), n: 0, open: true, el: null };
  emit({ k: "interaction", tr: pageLoad.tr, id: pageLoad.id, type: "load", t: pageLoad.t0, target: { tag: "page", text: location.pathname, src: null }, url: location.href });
  _setTimeout(function () { if (pageLoad) pageLoad.open = false; }, 4000);
  emit({ k: "hello", url: location.href, title: document.title, v: VERSION });
  if (document.readyState !== "complete") window.addEventListener("load", sendLocation);
})();
