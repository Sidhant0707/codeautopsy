// Builds the files that are copied into each Live X-ray sandbox into
// public/live-runner/. Run with `npm run live:build` after changing live-runner/src.
import { build } from "esbuild";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, "src");
const out = path.join(here, "..", "public", "live-runner");

await fs.mkdir(out, { recursive: true });

// The transform bundles Babel so the sandbox needs no extra npm installs.
await build({
  entryPoints: [path.join(src, "instrument.cjs")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node18",
  minify: true,
  legalComments: "none",
  logLevel: "warning",
  outfile: path.join(out, "transform.cjs"),
});

const copied = ["rt.js", "node-preload.cjs", "esm-hooks.mjs", "vite-plugin.mjs", "webpack-loader.cjs", "next-wrap.cjs", "node-version.cjs", "runner.mjs"];
for (const file of copied) await fs.copyFile(path.join(src, file), path.join(out, file));

const files = {};
for (const file of ["transform.cjs", ...copied]) {
  const data = await fs.readFile(path.join(out, file));
  files[file] = { bytes: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex") };
}
await fs.writeFile(path.join(out, "manifest.json"), JSON.stringify({ version: 1, files }, null, 2) + "\n");
console.log(`live-runner: wrote ${Object.keys(files).length} files to public/live-runner`);
