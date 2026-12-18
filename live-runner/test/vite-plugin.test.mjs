// Run: npm run live:test
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ca from "../src/vite-plugin.mjs";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const opts = { repoRoot: "/repo", runtimeFile: "/repo/.codeautopsy/rt.js", transformPath: path.join(SRC, "instrument.cjs") };

test("wrapFramework adds the plugin under vite and keeps the user's settings", () => {
  const theirs = { name: "theirs" };
  const out = ca.wrapFramework({ site: "https://x.dev", vite: { plugins: [theirs], server: { fs: { strict: false } } } }, opts);
  assert.equal(out.site, "https://x.dev");
  assert.deepEqual(out.vite.plugins.map((p) => p.name), ["codeautopsy-live", "theirs"]);
  assert.equal(out.vite.server.allowedHosts, true);
  assert.deepEqual(out.vite.server.fs, { strict: false });
  assert.equal(out.vite.server.hmr, undefined);
});

test("wrapFramework handles a missing config, a config function and the public preview", async () => {
  assert.deepEqual(ca.wrapFramework(undefined, opts).vite.plugins.map((p) => p.name), ["codeautopsy-live"]);
  const fn = ca.wrapFramework(async () => ({ vite: { server: { hmr: false } } }), { ...opts, publicHttps: true });
  const out = await fn();
  assert.equal(out.vite.server.hmr, false);
  const pub = ca.wrapFramework({}, { ...opts, publicHttps: true });
  assert.deepEqual(pub.vite.server.hmr, { clientPort: 443, protocol: "wss" });
});
