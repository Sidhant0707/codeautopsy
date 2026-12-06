"use strict";
// CodeAutopsy Live: webpack loader (used for Next.js). Runs first ("pre") on the
// project's own source files and hands the instrumented code to Next's compiler.
const path = require("path");

let transform = null;

module.exports = function codeautopsyLoader(source, map) {
  const opts = (typeof this.getOptions === "function" ? this.getOptions() : this.query) || {};
  if (this.cacheable) this.cacheable(true);
  const file = this.resourcePath;
  if (!transform) transform = require(opts.transformPath || path.join(__dirname, "transform.cjs"));
  if (!file || !transform.shouldInstrument(file, opts.repoRoot)) return this.callback(null, source, map);
  let out = null;
  try {
    out = transform.transformCode(String(source), file, {
      repoRoot: opts.repoRoot,
      runtimeFile: opts.runtimeFile,
      moduleKind: "auto",
    });
  } catch (e) {
    out = null;
  }
  if (!out) return this.callback(null, source, map);
  return this.callback(null, out.code, null);
};
