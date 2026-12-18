"use strict";
// CodeAutopsy Live: which Node.js version a repo asks for, and whether a version
// satisfies it. A small subset of semver ranges (^ ~ >= > <= < =, x, ||, a - b),
// which covers what package.json "engines", "devEngines" and .nvmrc files use.

const fs = require("fs");
const path = require("path");

// Node versions the runner can switch to (downloaded from the npm registry): the
// even-numbered releases still in use. Add each new one as it ships (twenty asks for 26).
const NODE_MAJORS = [26, 24, 22, 20, 18];
const LTS_NAMES = { hydrogen: 18, iron: 20, jod: 22, krypton: 24 };

function parse(v) {
  const m = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?/.exec(String(v).trim());
  if (!m) return null;
  const n = (s) => (s === undefined || /[xX*]/.test(s) ? null : Number(s));
  return { major: n(m[1]), minor: n(m[2]), patch: n(m[3]) };
}

function cmp(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** One comparator as [low, lowInclusive, high, highInclusive] bounds on [major, minor, patch]. */
function bounds(op, p) {
  const any = [null, false, null, false];
  if (!p || p.major === null) return any;
  const lo = [p.major, p.minor ?? 0, p.patch ?? 0];
  // The first version past a partial one: "18" -> 19.0.0, "18.2" -> 18.3.0.
  const next = p.minor === null ? [p.major + 1, 0, 0] : p.patch === null ? [p.major, p.minor + 1, 0] : null;
  switch (op) {
    case "^": {
      const hi = p.major > 0 || p.minor === null ? [p.major + 1, 0, 0] : p.minor > 0 || p.patch === null ? [0, p.minor + 1, 0] : [0, 0, p.patch + 1];
      return [lo, true, hi, false];
    }
    case "~":
      return [lo, true, p.minor === null ? [p.major + 1, 0, 0] : [p.major, p.minor + 1, 0], false];
    case ">=":
      return [lo, true, null, false];
    case ">":
      return next ? [next, true, null, false] : [lo, false, null, false];
    case "<=":
      return next ? [null, false, next, false] : [null, false, lo, true];
    case "<":
      return [null, false, lo, false];
    default: // "=" or a bare version: a partial one means the whole series
      return next ? [lo, true, next, false] : [lo, true, lo, true];
  }
}

function inBounds(v, [lo, loInc, hi, hiInc]) {
  if (lo && (loInc ? cmp(v, lo) < 0 : cmp(v, lo) <= 0)) return false;
  if (hi && (hiInc ? cmp(v, hi) > 0 : cmp(v, hi) >= 0)) return false;
  return true;
}

function comparatorSets(range) {
  return String(range)
    .split("||")
    .map((set) => {
      const s = set.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1");
      const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(s);
      if (hyphen) return [bounds(">=", parse(hyphen[1])), bounds("<=", parse(hyphen[2]))];
      return s
        .split(/\s+/)
        .filter(Boolean)
        .map((tok) => {
          const m = /^(>=|<=|>|<|=|\^|~)?(.*)$/.exec(tok);
          return bounds(m[1] || "=", parse(m[2]));
        });
    });
}

/** Whether `version` ("22.11.0") satisfies `range` ("^20 || >=22"). Unparseable ranges allow anything. */
function satisfies(version, range) {
  const p = parse(version);
  if (!p || p.major === null) return false;
  const v = [p.major, p.minor ?? 0, p.patch ?? 0];
  const sets = comparatorSets(range);
  if (!sets.length) return true;
  return sets.some((set) => set.every((b) => inBounds(v, b)));
}

/** Whether some release of Node `major` satisfies `range`. */
function majorFits(major, range) {
  const tries = [`${major}.0.0`, `${major}.999.0`];
  for (const set of comparatorSets(range)) for (const b of set) for (const edge of [b[0], b[2]]) if (edge && edge[0] === major) tries.push(edge.join("."));
  return tries.some((v) => satisfies(v, range));
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** The Node version range a project asks for, and where it says so. Null when it doesn't say. */
function requestedNode(dir) {
  let pkg = null;
  try {
    pkg = JSON.parse(readText(path.join(dir, "package.json")) || "null");
  } catch {
    pkg = null;
  }
  if (pkg) {
    const runtime = pkg.devEngines && pkg.devEngines.runtime;
    for (const r of Array.isArray(runtime) ? runtime : runtime ? [runtime] : []) {
      if (r && r.name === "node" && typeof r.version === "string") return { range: r.version, from: "package.json devEngines" };
    }
  }
  for (const file of [".nvmrc", ".node-version"]) {
    const text = readText(path.join(dir, file));
    if (!text) continue;
    const v = text.trim().split(/\s/)[0].toLowerCase();
    const lts = /^lts\/(\w+)$/.exec(v);
    if (lts && LTS_NAMES[lts[1]]) return { range: String(LTS_NAMES[lts[1]]), from: file };
    if (parse(v) && parse(v).major !== null) return { range: v.replace(/^v/, ""), from: file };
  }
  if (pkg && pkg.engines && typeof pkg.engines.node === "string") return { range: pkg.engines.node, from: "package.json engines" };
  return null;
}

/**
 * The Node major to run a project with, or null to keep the current one.
 * Only ever newer: a repo that needs Node 24 can't install on 22, but one that
 * asks for an older Node usually runs fine on a newer one, and its pin is often
 * stale (an .nvmrc saying 20 while its dependencies need 22). So: the oldest of
 * NODE_MAJORS above the current one that fits, when the current one doesn't.
 */
function pickNodeMajor(range, current) {
  if (!range || satisfies(current, range)) return null;
  const currentMajor = parseInt(String(current), 10);
  const newer = NODE_MAJORS.filter((m) => m > currentMajor).sort((a, b) => a - b);
  return newer.find((m) => majorFits(m, range)) || null;
}

module.exports = { satisfies, majorFits, requestedNode, pickNodeMajor, NODE_MAJORS };
