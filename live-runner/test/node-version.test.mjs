// Run: node --test live-runner/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { satisfies, pickNodeMajor, requestedNode } = require("../src/node-version.cjs");

test("checks versions against the ranges package.json files use", () => {
  const cases = [
    ["22.23.5", "^24.15.0", false],
    ["24.24.0", "^24.15.0", true],
    ["22.1.0", ">=18", true],
    ["22.1.0", "18.x", false],
    ["18.20.0", "18.x", true],
    ["20.3.0", "^18 || ^20", true],
    ["22.0.0", ">=18 <21", false],
    ["20.9.0", ">= 20.9.0", true],
    ["16.0.0", "14 - 16", true],
    ["17.0.0", "14 - 16", false],
    ["22.0.0", "*", true],
    ["20.1.5", "~20.1", true],
    ["22.0.0", "~20.1", false],
    ["20.5.0", "<=20", true],
    ["21.0.0", "<=20", false],
    ["19.0.0", ">18", true],
    ["18.5.0", ">18", false],
  ];
  for (const [version, range, expected] of cases) assert.equal(satisfies(version, range), expected, `${version} in ${range}`);
});

test("moves to a newer Node only when the repo needs one", () => {
  assert.equal(pickNodeMajor("^24.15.0", "22.23.5"), 24);
  assert.equal(pickNodeMajor("26.15.0", "22.23.5"), 26, "an .nvmrc pinning Node 26 (twenty)");
  assert.equal(pickNodeMajor(">=24", "20.19.0"), 24);
  assert.equal(pickNodeMajor(">=22.12", "20.19.0"), 22, "the closest newer one that fits");
  assert.equal(pickNodeMajor(">=18", "22.23.5"), null, "already fine");
  // Older pins are often stale (dependencies need newer), and newer Node runs them: keep the current one.
  assert.equal(pickNodeMajor("18.x", "22.23.5"), null);
  assert.equal(pickNodeMajor("20", "22.23.5"), null);
  assert.equal(pickNodeMajor("14.x", "22.23.5"), null);
});

test("reads devEngines first, then .nvmrc / .node-version, then engines", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ca-node-"));
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  assert.equal(requestedNode(dir), null);
  write("package.json", JSON.stringify({ engines: { node: ">=18" } }));
  assert.deepEqual(requestedNode(dir), { range: ">=18", from: "package.json engines" });
  write(".nvmrc", "lts/iron\n");
  assert.deepEqual(requestedNode(dir), { range: "20", from: ".nvmrc" });
  write(".nvmrc", "v22.11.0\n");
  assert.deepEqual(requestedNode(dir), { range: "22.11.0", from: ".nvmrc" });
  write("package.json", JSON.stringify({ engines: { node: ">=18" }, devEngines: { runtime: { name: "node", version: "^24.15.0", onFail: "download" } } }));
  assert.deepEqual(requestedNode(dir), { range: "^24.15.0", from: "package.json devEngines" });
  fs.rmSync(dir, { recursive: true, force: true });
});
