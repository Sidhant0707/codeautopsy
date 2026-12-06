// lib/entry-points.ts
//
// Finds every file a framework, runtime or tool loads directly (pages, API
// routes, scripts, configs, tests, package entry files). Dead-code detection
// walks the import graph from these; anything unreachable from all of them is
// likely unused. When unsure, a file is treated as an entry point, because a
// false "unused" warning is worse than a missed one.

import { dirname, joinPath, parseJsonc } from "@/lib/resolve-aliases";

const CODE = String.raw`\.(?:[cm]?[jt]sx?)$`;

const ENTRY_PATTERNS: RegExp[] = [
  // Next.js App Router special files and Pages Router
  new RegExp(String.raw`(?:^|/)app/(?:.+/)?(?:page|layout|route|loading|error|global-error|not-found|template|default|opengraph-image|twitter-image|icon|apple-icon|sitemap|robots|manifest)${CODE}`),
  new RegExp(String.raw`(?:^|/)pages/.+${CODE}`),
  new RegExp(String.raw`(?:^|/)(?:middleware|instrumentation|proxy)${CODE}`),
  // Remix / React Router
  new RegExp(String.raw`(?:^|/)app/routes/.+${CODE}`),
  new RegExp(String.raw`(?:^|/)app/(?:root|entry\.client|entry\.server)${CODE}`),
  // File-based routers: SvelteKit, TanStack Router/Start, SolidStart (every file in src/routes)
  /(?:^|\/)src\/routes\/.+\.(?:svelte|[cm]?[jt]sx?)$/,
  new RegExp(String.raw`(?:^|/)src/(?:router|client|ssr|start|routeTree\.gen)${CODE}`),
  // Astro, Nuxt
  /(?:^|\/)src\/hooks(?:\.server|\.client)?\.[jt]s$/,
  // Astro and Docusaurus pages, Docusaurus theme overrides
  /(?:^|\/)src\/pages\/.+\.(?:astro|mdx?|[cm]?[jt]sx?)$/,
  new RegExp(String.raw`(?:^|/)src/theme/.+${CODE}`),
  // CI scripts
  /(?:^|\/)\.github\/.+\.(?:[cm]?[jt]sx?|py)$/,
  /(?:^|\/)(?:layouts|plugins|server\/api|server\/routes|server\/middleware)\/.+\.(?:vue|[jt]s)$/,
  // App bootstraps
  new RegExp(String.raw`(?:^|/)src/(?:index|main|server|app|App)${CODE}`),
  // index/main/server files at the top of the repo or one folder down (server/index.js).
  // Deeper index files are usually re-export barrels, so they are not entries.
  new RegExp(String.raw`^(?:[^/]+/)?(?:index|main|server|app|worker|service-worker|sw)${CODE}`),
  // Tool configs, scripts, CLIs, serverless functions
  new RegExp(String.raw`(?:^|/)[^/]+\.config${CODE}`),
  new RegExp(String.raw`(?:^|/)(?:scripts?|bin|cli|tools)/.+${CODE}`),
  /(?:^|\/)(?:scripts?|bin|tools|hooks)\/.+\.py$/,
  /(?:^|\/)(?:alembic|migrations)\/.+\.py$/,
  new RegExp(String.raw`(?:^|/)turbo/generators/.+${CODE}`),
  new RegExp(String.raw`^api/.+${CODE}`),
  new RegExp(String.raw`(?:^|/)(?:netlify/functions|supabase/functions|functions)/.+${CODE}`),
  // Tests, fixtures, benchmarks and examples are run directly
  new RegExp(String.raw`\.(?:test|spec|e2e|bench)${CODE}`),
  /(?:^|\/)(?:__tests__|tests?|e2e|cypress|playwright|__fixtures__|fixtures?|bench|benchmarks?|examples?|playground|sandbox|emails)\//,
  // Docs content (MDX pages import components) and Next.js MDX component maps
  /\.mdx$/,
  new RegExp(String.raw`(?:^|/)mdx-components${CODE}`),
  /(?:^|\/)(?:test_[^/]+|[^/]+_test|conftest)\.py$/,
  // Python runtimes, packages and tools
  /(?:^|\/)(?:__main__|__init__|main|app|manage|wsgi|asgi|setup|cli|run|server)\.py$/,
  // HTML pages load scripts directly
  /\.html?$/,
];

function isRootLevelCode(path: string): boolean {
  return !path.includes("/") && /\.(?:[cm]?[jt]sx?|py)$/.test(path);
}

/** Entry files declared in package.json (main, module, bin, exports, …). */
function packageJsonEntries(pkg: { path: string; content: string }): string[] {
  let json: Record<string, unknown>;
  try {
    json = parseJsonc(pkg.content) as Record<string, unknown>;
  } catch {
    return [];
  }
  const dir = dirname(pkg.path);
  const found: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === "string") found.push(joinPath(dir, value));
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  };
  for (const key of ["main", "module", "source", "browser", "bin", "exports"]) collect(json[key]);
  return found;
}

/**
 * Folders whose every file is a route because of a router declared in
 * package.json (Expo Router treats each file in app/ as a screen).
 */
function routerFolders(pkg: { path: string; content: string }): string[] {
  let json: Record<string, unknown>;
  try {
    json = parseJsonc(pkg.content) as Record<string, unknown>;
  } catch {
    return [];
  }
  const deps = {
    ...((json.dependencies as Record<string, unknown>) ?? {}),
    ...((json.devDependencies as Record<string, unknown>) ?? {}),
  };
  const dir = dirname(pkg.path);
  const folders: string[] = [];
  if ("expo-router" in deps) folders.push(joinPath(dir, "app"), joinPath(dir, "src/app"));
  return folders;
}

/** Maps a build-output path (dist/index.js) to likely source files (src/index.ts). */
function sourceCandidates(path: string): string[] {
  const stem = path.replace(/\.(?:[cm]?[jt]sx?|d\.ts)$/, "");
  const srcStem = stem.replace(/(^|\/)(?:dist|build|lib|out)(\/|$)/, "$1src$2");
  const out = new Set<string>();
  for (const base of [stem, srcStem]) {
    for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]) out.add(base + ext);
    out.add(`${base}/index.ts`);
    out.add(`${base}/index.js`);
  }
  out.add(path);
  return [...out];
}

/** True for files meant to be run directly: `if __name__ == "__main__":` or a node shebang. */
export function isRunnableScript(path: string, content: string): boolean {
  if (path.endsWith(".py")) return /__name__\s*==\s*["']__main__["']/.test(content);
  return /^#!.*\b(?:node|tsx|ts-node|bun|deno)\b/.test(content);
}

/**
 * Returns the entry points among `paths`.
 * @param packageJsons contents of package.json files, if available
 * @param runnable files known to be run directly (see isRunnableScript)
 */
export function detectEntryPoints(
  paths: string[],
  packageJsons: Array<{ path: string; content: string }> = [],
  runnable: Iterable<string> = [],
): string[] {
  const pathSet = new Set(paths);
  const entries = new Set<string>();
  for (const path of runnable) if (pathSet.has(path)) entries.add(path);

  for (const path of paths) {
    if (isRootLevelCode(path) || ENTRY_PATTERNS.some((re) => re.test(path))) entries.add(path);
  }

  // Loose code files next to a package.json are usually scripts run directly
  // (same idea as files at the repo root).
  const packageDirs = new Set(packageJsons.map((p) => dirname(p.path)));
  for (const path of paths) {
    if (packageDirs.has(dirname(path)) && /\.(?:[cm]?[jt]sx?|py)$/.test(path)) entries.add(path);
  }

  for (const pkg of packageJsons) {
    for (const folder of routerFolders(pkg)) {
      for (const path of paths) {
        if (path.startsWith(folder + "/") && /\.(?:[cm]?[jt]sx?)$/.test(path)) entries.add(path);
      }
    }
    for (const declared of packageJsonEntries(pkg)) {
      for (const candidate of sourceCandidates(declared)) {
        if (pathSet.has(candidate)) entries.add(candidate);
      }
    }
  }

  return [...entries].sort();
}
