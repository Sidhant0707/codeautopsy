// CodeAutopsy Live: Node ESM loader hook. Instruments the project's own ES
// modules as Node loads them (CommonJS files are handled in node-preload.cjs).
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

let root = "";
let transform = null;

export async function initialize(data) {
  root = (data && data.root) || "";
  try {
    transform = createRequire(import.meta.url)(data.transform);
  } catch {
    transform = null;
  }
}

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!transform || !url.startsWith("file:") || result.source == null) return result;
  if (result.format !== "module" && result.format !== "module-typescript") return result;
  let file;
  try {
    file = fileURLToPath(url);
  } catch {
    return result;
  }
  if (!transform.shouldInstrument(file, root)) return result;
  try {
    const source = typeof result.source === "string" ? result.source : Buffer.from(result.source).toString("utf8");
    const out = transform.transformCode(source, file, { repoRoot: root, moduleKind: "esm" });
    if (out) return { ...result, source: out.code };
  } catch {
    // keep the original source
  }
  return result;
}
