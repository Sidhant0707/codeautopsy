// Run: node --test live-runner/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const { transformCode, shouldInstrument } = require("../src/instrument.cjs");
const { patch } = require("../src/next-wrap.cjs");

const ROOT = "/repo";

/** A minimal runtime with the same handle API as rt.js / node-preload.cjs. */
function makeRuntime() {
  const spans = [];
  const stack = [];
  let next = 1;
  const runtime = {
    real: true,
    m(file, meta, set) {
      const h = {
        e(i) {
          const sp = { id: next++, parent: stack.length ? stack[stack.length - 1].id : 0, file, name: meta[i][0], kind: meta[i][2], names: meta[i][3], done: false };
          spans.push(sp);
          stack.push(sp);
          return sp;
        },
        a(sp, values) { sp.args = Object.fromEntries(values.map((v, i) => [sp.names[i], v])); },
        l(sp) {
          const i = stack.lastIndexOf(sp);
          if (i !== -1) stack.splice(i, 1);
          sp.done = true;
        },
        x(sp, err) { sp.error = err.message; },
        r(sp, v) { sp.ret = v; return v; },
        s(sp, v) { const i = stack.lastIndexOf(sp); if (i !== -1) stack.splice(i, 1); return v; },
        u(sp, v) { if (stack[stack.length - 1] !== sp) { const i = stack.lastIndexOf(sp); if (i !== -1) stack.splice(i, 1); stack.push(sp); } return v; },
      };
      if (set) set(h);
      return h;
    },
  };
  return { runtime, spans, stack };
}

function run(code, file = "/repo/src/mod.js") {
  const out = transformCode(code, file, { repoRoot: ROOT, moduleKind: "cjs" });
  assert.ok(out, "transform returned null");
  const { runtime, spans, stack } = makeRuntime();
  const sandbox = { module: { exports: {} }, setTimeout, Promise, console };
  sandbox.exports = sandbox.module.exports;
  sandbox.globalThis = sandbox;
  sandbox.__CA = runtime;
  vm.runInNewContext(out.code, sandbox, { filename: file });
  return { exports: sandbox.module.exports, spans, stack, code: out.code };
}

test("keeps behaviour: return values, this, arguments, errors", () => {
  const { exports, spans } = run(`
    function add(a, b) { return a + b; }
    const obj = { base: 10, plus(n) { return this.base + n; } };
    const count = function () { return arguments.length; };
    const boom = () => { throw new Error("bad"); };
    const arrow = (x) => x * 2;
    module.exports = { add, obj, count, boom, arrow };
  `);
  assert.equal(exports.add(2, 3), 5);
  assert.equal(exports.obj.plus(5), 15);
  assert.equal(exports.count(1, 2, 3), 3);
  assert.equal(exports.arrow(21), 42);
  assert.throws(() => exports.boom(), /bad/);
  const names = spans.map((s) => s.name);
  assert.deepEqual(names, ["add", "plus", "count", "arrow", "boom"]);
  assert.deepEqual(spans[0].args, { a: 2, b: 3 });
  assert.equal(spans[0].ret, 5);
  assert.equal(spans[4].error, "bad");
  assert.ok(spans.every((s) => s.done));
});

test("nests calls and keeps the parent across await", async () => {
  const { exports, spans, stack } = run(`
    async function load(id) { const user = await fetchUser(id); return format(user); }
    async function fetchUser(id) { await new Promise((r) => setTimeout(r, 5)); return { id, name: "Ada" }; }
    function format(user) { return user.name.toUpperCase(); }
    module.exports = { load };
  `);
  const both = await Promise.all([exports.load(1), exports.load(2)]);
  assert.deepEqual(both, ["ADA", "ADA"]);
  const loads = spans.filter((s) => s.name === "load");
  const formats = spans.filter((s) => s.name === "format");
  assert.equal(loads.length, 2);
  // format() runs after an await, but its parent is still the right load() call.
  assert.deepEqual(formats.map((f) => f.parent).sort(), loads.map((l) => l.id).sort());
  assert.equal(stack.length, 0);
});

test("restores the span in catch blocks after a rejected await", async () => {
  const { exports, spans } = run(`
    async function save() {
      try { await Promise.reject(new Error("offline")); }
      catch (e) { return report(e.message); }
    }
    function report(msg) { return "reported " + msg; }
    module.exports = { save };
  `);
  assert.equal(await exports.save(), "reported offline");
  const save = spans.find((s) => s.name === "save");
  const report = spans.find((s) => s.name === "report");
  assert.equal(report.parent, save.id);
});

test("leaves generators, getters, setters and constructors alone", () => {
  const { exports, spans, code } = run(`
    function* gen() { yield 1; yield 2; }
    class Box { constructor(v) { this.v = v; } get value() { return this.v; } set value(x) { this.v = x; } double() { return this.v * 2; } }
    module.exports = { gen, Box };
  `);
  assert.deepEqual([...exports.gen()], [1, 2]);
  const b = new exports.Box(4);
  b.value = 5;
  assert.equal(b.value, 5);
  assert.equal(b.double(), 10);
  assert.deepEqual(spans.map((s) => s.name), ["Box.double"]);
  assert.ok(!/function\* gen\(\) \{const __caH/.test(code));
});

test("keeps directives first and names handlers, routes and components", () => {
  const src = `'use client';
export async function action() { 'use server'; return 1; }
export default function Page({ items }) {
  return <ul>{items.map((i) => <li key={i} onClick={() => select(i)}>{i}</li>)}</ul>;
}
function select() {}
app.post("/todos", (req, res) => res.json({}));
`;
  const out = transformCode(src, "/repo/app/page.jsx", { repoRoot: ROOT, runtimeFile: "/repo/.codeautopsy/rt.js" });
  assert.ok(out.code.startsWith("'use client';"), "file directive stays first");
  assert.match(out.code, /async function action\(\) \{'use server';const __caH/);
  assert.match(out.code, /import "\.\.\/\.codeautopsy\/rt\.js"/);
  assert.match(out.code, /"Page", ?\d+, ?"component"/);
  assert.match(out.code, /"onClick on <li>", ?\d+, ?"handler"/);
  assert.match(out.code, /"POST \/todos", ?\d+, ?"route"/);
  assert.match(out.code, /<ul data-ca-src="app\/page\.jsx:4">/);
  assert.equal(out.code.match(/data-ca-src=/g).length, 2, "ul and li are tagged once each");
});

test("line numbers stay the same", () => {
  const src = "const a = 1;\n\nfunction f() {\n  return a;\n}\n\nexport function g() {\n  throw new Error('x');\n}\n";
  const out = transformCode(src, "/repo/src/x.ts", { repoRoot: ROOT });
  const lines = out.code.split("\n");
  assert.match(lines[2], /function f\(\)/);
  assert.match(lines[7], /throw new Error\('x'\)/);
});

test("only instruments the project's own source files", () => {
  assert.equal(shouldInstrument("/repo/src/app.tsx", ROOT), true);
  assert.equal(shouldInstrument("/repo/node_modules/react/index.js", ROOT), false);
  assert.equal(shouldInstrument("/repo/.next/server/app/page.js", ROOT), false);
  assert.equal(shouldInstrument("/repo/src/app.test.ts", ROOT), false);
  assert.equal(shouldInstrument("/repo/vite.config.ts", ROOT), false);
  assert.equal(shouldInstrument("/repo/dist/bundle.js", ROOT), false);
  assert.equal(shouldInstrument("/elsewhere/x.ts", ROOT), false);
  assert.equal(shouldInstrument("/repo/src/types.d.ts", ROOT), false);
  assert.equal(transformCode("/*codeautopsy-instrumented*/ function x(){}", "/repo/a.js", { repoRoot: ROOT }), null);
  assert.equal(transformCode("this is not ( valid", "/repo/a.js", { repoRoot: ROOT }), null);
});

test("a file beside the runtime folder imports it as a relative path", () => {
  // middleware.ts / instrumentation.ts at the app root: ".codeautopsy/rt.js" would be read as a package name.
  const out = transformCode("export function middleware() { return 1; }\n", "/repo/middleware.ts", { repoRoot: ROOT, runtimeFile: "/repo/.codeautopsy/rt.js" });
  assert.match(out.code, /import "\.\/\.codeautopsy\/rt\.js"/);
  const nested = transformCode("export function f() { return 1; }\n", "/repo/src/lib/f.ts", { repoRoot: ROOT, runtimeFile: "/repo/.codeautopsy/rt.js" });
  assert.match(nested.code, /import "\.\.\/\.\.\/\.codeautopsy\/rt\.js"/);
});

test("tags HTML and custom elements only, never other renderers' elements", () => {
  const src = `export function Scene() {
  return (
    <div>
      <motion.button>go</motion.button>
      <my-widget />
      <svg><path d="M0 0" /></svg>
      <Canvas>
        <mesh>
          <boxGeometry />
          <meshStandardMaterial color="hotpink" />
        </mesh>
        <group />
      </Canvas>
    </div>
  );
}
`;
  const out = transformCode(src, "/repo/src/scene.jsx", { repoRoot: ROOT });
  for (const tag of ["div", "motion.button", "my-widget", "svg"]) assert.match(out.code, new RegExp(`<${tag.replace(".", "\\.")} data-ca-src=`), tag);
  // React Three Fiber reads "data-ca-src" as the path data.ca.src on a three.js object and crashes.
  for (const tag of ["mesh", "boxGeometry", "meshStandardMaterial", "group", "path", "Canvas"]) assert.doesNotMatch(out.code, new RegExp(`<${tag} data-ca-src=`), tag);
});

test("next wrapper adds the loader and keeps iframe-blocking headers out", async () => {
  const cfg = patch(
    {
      async headers() {
        return [
          { source: "/(.*)", headers: [{ key: "X-Frame-Options", value: "DENY" }] },
          { source: "/api/(.*)", headers: [{ key: "Cache-Control", value: "no-store" }, { key: "Content-Security-Policy", value: "frame-ancestors 'none'; default-src 'self'" }] },
        ];
      },
    },
    { loaderPath: "/l.cjs", repoRoot: "/repo", runtimeFile: "/repo/.codeautopsy/rt.js", transformPath: "/t.cjs", nextMajor: 16 },
  );
  const rules = await cfg.headers();
  assert.equal(rules.length, 1);
  assert.deepEqual(rules[0].headers.map((h) => h.key), ["Cache-Control", "Content-Security-Policy"]);
  assert.equal(rules[0].headers[1].value, "default-src 'self'");
  const wp = cfg.webpack({ module: { rules: [] } }, {});
  assert.equal(wp.module.rules[0].enforce, "pre");
  assert.equal(wp.module.rules[0].use[0].loader, "/l.cjs");
  assert.ok(cfg.allowedDevOrigins.includes("*.e2b.app"));
});

test("reports settings that are read without a value, and never their values", () => {
  const src = [
    "const url = process.env.SUPABASE_URL;",
    "const key = process.env['SUPABASE_KEY'];",
    "const { STRIPE_KEY, PORT: port = 3000 } = process.env;",
    "process.env.WRITTEN = 'x';",
    "delete process.env.GONE;",
    "function region() { return process.env.REGION || 'eu'; }",
    "module.exports = { url, key, STRIPE_KEY, port, region: region(), written: process.env.WRITTEN };",
  ].join("\n");
  const out = transformCode(src, "/repo/lib/config.js", { repoRoot: ROOT, moduleKind: "cjs" });
  assert.ok(out, "transform returned null");
  const reads = [];
  const sandbox = { module: { exports: {} }, console, process: { env: { SUPABASE_KEY: "sb-secret-value", REGION: "" } } };
  sandbox.exports = sandbox.module.exports;
  sandbox.globalThis = sandbox;
  sandbox.__CA = { real: true, m: makeRuntime().runtime.m, env: (file, name, line) => reads.push({ file, name, line }) };
  vm.runInNewContext(out.code, sandbox, { filename: "/repo/lib/config.js" });
  const ex = sandbox.module.exports;
  assert.equal(ex.url, undefined);
  assert.equal(ex.key, "sb-secret-value");
  assert.equal(ex.port, 3000);
  assert.equal(ex.region, "eu");
  assert.equal(ex.written, "x");
  assert.equal(sandbox.process.env.WRITTEN, "x");
  assert.deepEqual(
    reads.map((r) => `${r.name}@${r.line}`).sort(),
    ["PORT@3", "REGION@6", "STRIPE_KEY@3", "SUPABASE_URL@1", "WRITTEN@7"].filter((x) => x !== "WRITTEN@7").sort(),
  );
  assert.ok(reads.every((r) => r.file === "lib/config.js"));
  assert.ok(!JSON.stringify(reads).includes("sb-secret-value"));
});

test("reads in files without functions still work, including import.meta.env", () => {
  const out = transformCode("export const api = import.meta.env.VITE_API_URL ?? '/api';\n", "/repo/src/env.ts", { repoRoot: ROOT, runtimeFile: "/repo/.codeautopsy/rt.js" });
  assert.ok(out, "transform returned null");
  assert.match(out.code, /__caV\("VITE_API_URL", import\.meta\.env\.VITE_API_URL, 1\)/);
  assert.match(out.code, /^import "\.\.\/\.codeautopsy\/rt\.js";/);
  // Without the runtime (no __CA), reads just return their value.
  const sandbox = { module: { exports: {} }, process: { env: {} } };
  sandbox.globalThis = sandbox;
  const cjs = transformCode("module.exports = process.env.MISSING || 'fallback';", "/repo/a.js", { repoRoot: ROOT, moduleKind: "cjs" });
  vm.runInNewContext(cjs.code, sandbox);
  assert.equal(sandbox.module.exports, "fallback");
});

test("codeOnly keeps real code and hides comments, strings and docs, keeping line numbers", () => {
  const { codeOnly } = require("../src/instrument.cjs");
  const src = [
    "// const { A, B } = process.env",
    "const url = process.env.SUPABASE_URL; /* process.env.IN_BLOCK */",
    'const s = "process.env.IN_STRING", k = process.env["BRACKET_KEY"], q = process.env[\'SQ_KEY\'];',
    "const t = `${process.env.IN_EXPR}/x process.env.IN_TEXT ${ {a: 1}.a } ${process.env.AFTER}`;",
    "const r = /process.env.IN_REGEX/g, half = a / b / process.env.DIVIDED;",
    "const el = <p>Don't {process.env.NEXT_PUBLIC_JSX} it's</p>;",
    "</div>; const z = process.env.AFTER_CLOSE;",
  ].join("\n");
  const out = codeOnly(src, "a.tsx");
  assert.equal(out.length, src.length);
  const reads = [...out.matchAll(/process\.env(?:\.(\w+)|\[\s*["'](\w+)["']\s*\])/g)].map((m) => `${m[1] || m[2]}@${out.slice(0, m.index).split("\n").length}`);
  assert.deepEqual(reads, ["SUPABASE_URL@2", "BRACKET_KEY@3", "SQ_KEY@3", "IN_EXPR@4", "AFTER@4", "DIVIDED@5", "NEXT_PUBLIC_JSX@6", "AFTER_CLOSE@7"]);

  const vue = codeOnly("<template>{{ process.env.IN_TEMPLATE }}</template>\n<script setup>\nconst x = import.meta.env.VITE_IN_SCRIPT\n</script>\n<p>import.meta.env.IN_HTML</p>", "a.vue");
  assert.deepEqual(vue.match(/env\.\w+/g), ["env.VITE_IN_SCRIPT"]);
  const astro = codeOnly("---\nconst k = import.meta.env.PUBLIC_KEY;\n---\n<p>import.meta.env.IN_PAGE</p>", "a.astro");
  assert.deepEqual(astro.match(/env\.\w+/g), ["env.PUBLIC_KEY"]);
});
