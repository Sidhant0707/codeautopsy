// Run: npm run live:test
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PRELOAD = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "node-preload.cjs");

function runWithPreload(dir, file, extraEnv = {}) {
  return execFileSync(process.execPath, [file], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(PRELOAD)}`, CA_REPO_ROOT: dir, CA_COLLECTOR_PORT: "1", CA_TOKEN: "test", ...extraEnv },
  }).trim();
}

test("a missing optional ES module still fails with a native error (pnpm 11's pnpmfile check)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ca-esm-"));
  fs.writeFileSync(
    path.join(dir, "main.mjs"),
    // A file URL, as pnpm imports it (a bare Windows path isn't a valid ES module specifier);
    // one string, so a terminal that forces colour doesn't colour a printed boolean.
    `import util from "node:util";\ntry { await import(${JSON.stringify(pathToFileURL(path.join(dir, ".pnpmfile.mjs")).href)}); } catch (e) { console.log(String(util.types.isNativeError(e)) + " " + e.code); }\n`,
  );
  assert.equal(runWithPreload(dir, "main.mjs"), "true ERR_MODULE_NOT_FOUND");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("adds the tracing loader to Create React App's webpack config", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ca-cra-"));
  const rs = path.join(dir, "node_modules", "react-scripts");
  fs.mkdirSync(path.join(rs, "config"), { recursive: true });
  fs.mkdirSync(path.join(rs, "scripts"), { recursive: true });
  fs.writeFileSync(
    path.join(rs, "config", "webpack.config.js"),
    `class ModuleScopePlugin {}\nmodule.exports = function (env) { return { mode: env, module: { rules: [{ oneOf: [] }] }, resolve: { plugins: [new ModuleScopePlugin(), { keep: true }] } }; };\n`,
  );
  // As react-scripts' own start script loads it.
  fs.writeFileSync(
    path.join(rs, "scripts", "start.js"),
    `const factory = require("../config/webpack.config");\nconst c = factory("development");\nconsole.log(JSON.stringify({ first: c.module.rules[0].use && c.module.rules[0].use[0].loader, enforce: c.module.rules[0].enforce, rules: c.module.rules.length, plugins: c.resolve.plugins.length }));\n`,
  );
  const opts = { loaderPath: "/x/webpack-loader.cjs", repoRoot: dir, runtimeFile: path.join(dir, ".codeautopsy", "rt.js"), transformPath: "/x/transform.cjs" };
  const out = JSON.parse(runWithPreload(dir, path.join(rs, "scripts", "start.js"), { CA_CRA_WEBPACK: JSON.stringify(opts) }));
  assert.deepEqual(out, { first: "/x/webpack-loader.cjs", enforce: "pre", rules: 2, plugins: 1 });
  // Without CA_CRA_WEBPACK (any other app) the config is left alone.
  const plain = JSON.parse(runWithPreload(dir, path.join(rs, "scripts", "start.js")));
  assert.equal(plain.rules, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
