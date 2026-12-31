// lib/design/layers.ts
// Multi-stage classification helpers for deterministic HLD and LLD diagrams:
//   1. Filter non-code / test / trivial package-marker files
//   2. Partition files into explicit runtime islands (no cross-stack buckets)
//   3. Classify architectural layer + refined UML stereotype using path + AST signals

export type RuntimeIslandId =
  | "frontend"
  | "backend_python"
  | "backend_node"
  | "backend_other"
  | "infra";

export interface RuntimeIslandMeta {
  id: RuntimeIslandId;
  label: string;
  namespaceName: string;
  order: number;
  color: string;
}

export const RUNTIME_ISLANDS: Record<RuntimeIslandId, RuntimeIslandMeta> = {
  frontend: {
    id: "frontend",
    label: "Frontend (Web / UI)",
    namespaceName: "Frontend",
    order: 0,
    color: "#38bdf8",
  },
  backend_node: {
    id: "backend_node",
    label: "Backend (Node / TS)",
    namespaceName: "BackendNode",
    order: 1,
    color: "#a78bfa",
  },
  backend_python: {
    id: "backend_python",
    label: "Backend (Python)",
    namespaceName: "BackendPython",
    order: 2,
    color: "#34d399",
  },
  backend_other: {
    id: "backend_other",
    label: "Backend / Core",
    namespaceName: "BackendCore",
    order: 3,
    color: "#fbbf24",
  },
  infra: {
    id: "infra",
    label: "CLI & Scripts",
    namespaceName: "Scripts",
    order: 4,
    color: "#94a3b8",
  },
};

export type ArchLayerId =
  | "entry"
  | "client"
  | "api"
  | "service"
  | "data"
  | "lib"
  | "infra"
  | "other";

export interface ArchLayerMeta {
  id: ArchLayerId;
  label: string;
  shortLabel: string;
  order: number;
  color: string;
}

export const ARCH_LAYERS: Record<ArchLayerId, ArchLayerMeta> = {
  entry: {
    id: "entry",
    label: "Entry & UI",
    shortLabel: "entry",
    order: 0,
    color: "#38bdf8",
  },
  client: {
    id: "client",
    label: "API Client & State",
    shortLabel: "client",
    order: 1,
    color: "#818cf8",
  },
  api: {
    id: "api",
    label: "API & Routes",
    shortLabel: "api",
    order: 2,
    color: "#a78bfa",
  },
  service: {
    id: "service",
    label: "Core & Services",
    shortLabel: "service",
    order: 3,
    color: "#34d399",
  },
  data: {
    id: "data",
    label: "Data & Schemas",
    shortLabel: "data",
    order: 4,
    color: "#fbbf24",
  },
  lib: {
    id: "lib",
    label: "Shared Lib & Utils",
    shortLabel: "lib",
    order: 5,
    color: "#94a3b8",
  },
  infra: {
    id: "infra",
    label: "Config & Scripts",
    shortLabel: "infra",
    order: 6,
    color: "#64748b",
  },
  other: {
    id: "other",
    label: "Modules",
    shortLabel: "module",
    order: 7,
    color: "#64748b",
  },
};

export function normalizeRepoPath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+/g, "/");
}

/**
 * Format representative file labels: use bare basename when unique within
 * the cluster, otherwise prepend the parent directory (`parent/name`).
 */
export function formatClusterFileLabels(files: string[]): string[] {
  const counts = new Map<string, number>();
  for (const f of files) {
    const base = fileBaseName(f);
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  return files.map((f) => {
    const normalized = normalizeRepoPath(f);
    const base = fileBaseName(normalized);
    if ((counts.get(base) ?? 0) <= 1) return base;
    const parts = normalized.split("/");
    return parts.length >= 2 ? `${parts[parts.length - 2]}/${base}` : normalized;
  });
}

export function isNonCodeOrTestFile(filePath: string): boolean {
  const lower = normalizeRepoPath(filePath).toLowerCase();
  const segments = lower.split("/");
  const base = segments[segments.length - 1] ?? lower;

  if (
    segments.includes("__tests__") ||
    segments.includes("tests") ||
    segments.includes("test") ||
    segments.includes("eval") ||
    segments.includes("evals") ||
    segments.includes("evaluation") ||
    segments.includes("benchmarks") ||
    segments.includes("benchmark") ||
    segments.includes("experiments") ||
    segments.includes("experiment") ||
    segments.includes("examples") ||
    segments.includes("example") ||
    segments.includes("fixtures") ||
    segments.includes("scripts") ||
    segments.includes("node_modules") ||
    segments.includes(".next")
  ) {
    return true;
  }

  if (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(base) ||
    base.startsWith("test_") ||
    base.endsWith("_test.py") ||
    base.endsWith("_test.go") ||
    base.endsWith("_spec.rb") ||
    /^(verify_|bench|run_.*(eval|exp|experiment|bench))/.test(base) ||
    /^run_v\d+_/.test(base)
  ) {
    return true;
  }

  if (
    /\.(md|mdx|txt|rst|json|ya?ml|toml|lock|csv|svg|png|jpg|jpeg|gif|ico|css|scss|env|example|patch)$/i.test(
      base,
    )
  ) {
    return true;
  }

  return false;
}

export interface TrivialFileContext {
  symbolCount?: number;
  outDegree?: number;
  inDegree?: number;
  contentLength?: number;
}

/**
 * Package markers and tiny metadata files that pollute HLD/LLD diagrams
 * when surfaced as standalone boxes.
 *
 * `__init__.py` and `__main__.py` are NEVER unconditionally excluded — they
 * are only treated as trivial when evidence shows they contain no meaningful
 * symbols, imports, or code.
 */
export function isTrivialModuleFile(
  filePath: string,
  context?: TrivialFileContext,
): boolean {
  const lower = normalizeRepoPath(filePath).toLowerCase();
  const base = lower.split("/").pop() ?? lower;

  if (base === "__init__.py" || base === "__main__.py") {
    if (!context) return false;
    const hasSymbols = (context.symbolCount ?? 0) > 0;
    const hasOutgoing = (context.outDegree ?? 0) > 0;
    const hasMeaningfulContent =
      context.contentLength !== undefined && context.contentLength > 60;
    return !hasSymbols && !hasOutgoing && !hasMeaningfulContent;
  }

  if (
    base === "__version__.py" ||
    base === "version.py" ||
    base === "version.ts" ||
    base === "version.js" ||
    base === "conftest.py" ||
    base === "setup.py" ||
    base === "next-env.d.ts"
  ) {
    if (
      context &&
      ((context.symbolCount ?? 0) > 2 || (context.outDegree ?? 0) > 0)
    ) {
      return false;
    }
    return true;
  }

  return false;
}

/**
 * Backwards-compatible alias used by older callers if any.
 */
export function isTestOrDocFile(filePath: string): boolean {
  return isNonCodeOrTestFile(filePath);
}

export function isPythonFile(filePath: string): boolean {
  return /\.py$/i.test(filePath);
}

export function isFrontendFileExtension(filePath: string): boolean {
  return /\.(tsx|jsx|vue|svelte)$/i.test(filePath);
}

export function isJsTsFile(filePath: string): boolean {
  return /\.[cm]?[jt]sx?$/i.test(filePath);
}

/**
 * Detect whether a repository has a clear frontend (UI) codebase so
 * TS/JS helpers like `api.ts` and `localStorage.ts` stay on the frontend island
 * instead of being lumped into backend API/Data layers.
 */
export function detectHasFrontendUI(files: string[]): boolean {
  return files.some(
    (f) =>
      isFrontendFileExtension(f) ||
      /(^|\/)(components|pages|views|screens|frontend|web|client)(\/|$)/i.test(
        f.replace(/\\/g, "/"),
      ),
  );
}

export function detectRuntime(
  filePath: string,
  context: {
    hasFrontendUI: boolean;
    hasPythonBackend: boolean;
    frontendDirs: ReadonlySet<string>;
  },
): RuntimeIslandId {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
  const lower = normalized.toLowerCase();
  const segments = lower.split("/");
  const base = segments[segments.length - 1] ?? lower;

  // Python files always live in backend_python (or infra if pure script)
  if (isPythonFile(lower)) {
    if (segments.includes("scripts") || segments.includes("cli")) {
      return "infra";
    }
    return "backend_python";
  }

  // CLI / config / scripts
  if (
    segments.includes("scripts") ||
    segments.includes("cli") ||
    base.includes(".config.")
  ) {
    return "infra";
  }

  // Explicit Node/TS backend/server paths take precedence over broad frontend
  // directory heuristics (so `src/app/api/users/route.ts` and `app/api/**`
  // stay `backend_node` even when `src/app/page.tsx` exists).
  const isExplicitServerPath =
    segments.includes("api") ||
    segments.includes("server") ||
    segments.includes("backend") ||
    segments.includes("webhooks") ||
    segments.includes("prisma") ||
    segments.includes("supabase") ||
    segments.includes("db") ||
    segments.includes("database") ||
    base === "route.ts" ||
    base === "route.js" ||
    base === "middleware.ts" ||
    base === "middleware.js";

  if (
    isJsTsFile(lower) &&
    isExplicitServerPath &&
    !isFrontendFileExtension(lower) &&
    !segments.includes("frontend")
  ) {
    return "backend_node";
  }

  // Explicit frontend UI extensions and directories
  if (
    isFrontendFileExtension(lower) ||
    segments.includes("frontend") ||
    segments.includes("web") ||
    segments.includes("components") ||
    segments.includes("hooks") ||
    segments.includes("views") ||
    segments.includes("screens") ||
    (segments[0] && context.frontendDirs.has(segments[0]))
  ) {
    return "frontend";
  }

  if (isJsTsFile(lower)) {
    // Browser storage and frontend API SDK files belong on the frontend island
    if (
      /localstorage|sessionstorage|indexeddb/i.test(base) ||
      (context.hasFrontendUI && context.hasPythonBackend)
    ) {
      return "frontend";
    }
    if (context.hasFrontendUI && segments.includes("lib")) {
      return "backend_node";
    }
    if (context.hasFrontendUI) {
      return "frontend";
    }
    return "backend_node";
  }

  return "backend_other";
}

export function classifyLayer(
  filePath: string,
  entryPointSet: ReadonlySet<string> = new Set(),
  runtime?: RuntimeIslandId,
): ArchLayerId {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
  const lower = normalized.toLowerCase();
  const segments = lower.split("/");
  const base = segments[segments.length - 1] ?? lower;

  // Browser storage & frontend API SDKs stay in the `client` layer on frontend
  if (runtime === "frontend" || isFrontendFileExtension(lower)) {
    if (/localstorage|sessionstorage|indexeddb|storage\./i.test(base)) {
      return "client";
    }
    if (
      /(^|\/)(api|client|sdk|fetcher)\.[cm]?[jt]s$/i.test(lower) ||
      (segments.includes("lib") && /^api\./i.test(base))
    ) {
      return "client";
    }
    if (
      entryPointSet.has(filePath) ||
      segments.includes("components") ||
      segments.includes("pages") ||
      segments.includes("views") ||
      segments.includes("ui") ||
      segments.includes("screens") ||
      isFrontendFileExtension(lower)
    ) {
      return "entry";
    }
    if (segments.includes("hooks") || segments.includes("state")) {
      return "service";
    }
    if (
      segments.includes("lib") ||
      segments.includes("utils") ||
      segments.includes("helpers") ||
      segments.includes("types") ||
      segments.includes("constants") ||
      /(env|config|util|helper|format|types)\./i.test(base)
    ) {
      return "lib";
    }
    return "client";
  }

  // Explicit service/core directories take precedence over filename heuristics
  // (so e.g. `services/feedback.py` is classified as `service`, not `api`).
  const inServiceDir =
    segments.includes("services") ||
    segments.includes("service") ||
    segments.includes("core") ||
    segments.includes("pipeline") ||
    segments.includes("pipelines") ||
    segments.includes("domain");

  // API / transport layer (server routes & handlers)
  if (
    segments.includes("api") ||
    segments.includes("routes") ||
    segments.includes("routers") ||
    segments.includes("controllers") ||
    segments.includes("endpoints") ||
    segments.includes("handlers") ||
    segments.includes("webhooks") ||
    (!inServiceDir &&
      (/(^|_|-)(route|router|controller|handler|webhook|middleware)\./.test(base) ||
        base === "route.ts" ||
        base === "route.js" ||
        (runtime === "backend_python" &&
          /(^|_|-)(api|explain|feedback|health)\./.test(base))))
  ) {
    return "api";
  }

  // Data / persistence / schemas
  if (
    segments.includes("models") ||
    segments.includes("schemas") ||
    segments.includes("schema") ||
    segments.includes("db") ||
    segments.includes("database") ||
    segments.includes("prisma") ||
    segments.includes("supabase") ||
    segments.includes("repositories") ||
    segments.includes("repository") ||
    segments.includes("entities") ||
    segments.includes("store") ||
    segments.includes("storage") ||
    segments.includes("migrations") ||
    /(^|_|-)(schema|schemas|model|models|db|database|repo|repository|storage|supabase|redis|store)\./.test(
      base,
    )
  ) {
    return "data";
  }

  // Server entry points (FastAPI/Flask/Node main.py, app.py, server.ts)
  if (
    entryPointSet.has(filePath) ||
    /^(main|app|server|wsgi|asgi|index)\.(py|ts|js|go|rs)$/.test(base)
  ) {
    return "entry";
  }

  // Core business logic / services / pipelines
  if (
    segments.includes("services") ||
    segments.includes("service") ||
    segments.includes("core") ||
    segments.includes("pipeline") ||
    segments.includes("pipelines") ||
    segments.includes("engine") ||
    segments.includes("engines") ||
    segments.includes("domain") ||
    segments.includes("workflows") ||
    segments.includes("algorithms") ||
    segments.includes("agents") ||
    segments.includes("analysis") ||
    segments.includes("debug") ||
    segments.includes("live") ||
    segments.includes("chat") ||
    /(service|pipeline|engine|generator|analyzer|analysis|parser|ranker|builder|worker|processor|runner|xai)\./.test(
      base,
    )
  ) {
    return "service";
  }

  // Shared utilities / helpers / types
  if (
    segments.includes("lib") ||
    segments.includes("utils") ||
    segments.includes("util") ||
    segments.includes("helpers") ||
    segments.includes("helper") ||
    segments.includes("common") ||
    segments.includes("shared") ||
    segments.includes("types") ||
    segments.includes("constants") ||
    segments.includes("validations") ||
    /(util|utils|helper|helpers|common|shared|types|config|constants|format|validate|env)\./.test(
      base,
    )
  ) {
    return "lib";
  }

  // Scripts / config
  if (
    segments.includes("scripts") ||
    segments.includes("config") ||
    segments.includes("cli") ||
    base.includes(".config.")
  ) {
    return "infra";
  }

  return "other";
}

/**
 * Refined UML stereotype combining runtime, path role, and AST symbol hints.
 */
export function classifyStereotype(
  filePath: string,
  runtime: RuntimeIslandId,
  layer: ArchLayerId,
  symbols: string[] = [],
): string {
  const base = fileBaseName(filePath).toLowerCase();

  if (/localstorage|sessionstorage|indexeddb/i.test(base)) {
    return "client-store";
  }
  if (runtime === "frontend" && /(^|_)api\./.test(base)) {
    return "client";
  }
  if (/schema|dto|types\./.test(base)) {
    return "schema";
  }
  if (
    /(^|_)(db|repo|repository)\./.test(base) ||
    symbols.some((s) => /Store$|Repository$/.test(s))
  ) {
    return "repository";
  }
  if (layer === "client") return "client";
  if (layer === "api") return "api";
  if (layer === "data") return "data";
  if (layer === "service") return "service";
  if (layer === "entry") return runtime === "frontend" ? "ui" : "entry";
  if (layer === "lib") return "util";
  return "module";
}

const SHARED_ROOT_DIRS = new Set(["src", "app", "lib", "packages", "apps"]);

export function buildRuntimeContext(files: string[]) {
  const hasFrontendUI = detectHasFrontendUI(files);
  const hasPythonBackend = files.some((f) => isPythonFile(f));
  const frontendDirs = new Set<string>();

  for (const f of files) {
    const normalized = normalizeRepoPath(f);
    const parts = normalized.split("/");
    if (parts.length > 1 && isFrontendFileExtension(normalized)) {
      const top = parts[0].toLowerCase();
      if (!SHARED_ROOT_DIRS.has(top)) {
        frontendDirs.add(top);
      }
    }
  }

  return { hasFrontendUI, hasPythonBackend, frontendDirs };
}

export function fileBaseName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  return normalized.split("/").pop() ?? normalized;
}

export function shortDirName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx > -1 ? normalized.slice(0, idx) : ".";
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return count === 1 ? `${count} ${singular}` : `${count} ${plural}`;
}

/**
 * Make a string safe as a Mermaid node/class identifier.
 */
export function sanitizeMermaidId(raw: string): string {
  let id = raw.replace(/[^a-zA-Z0-9_]/g, "_").replace(/_+/g, "_");
  id = id.replace(/^_+|_+$/g, "");
  if (!id) id = "node";
  if (/^[0-9]/.test(id)) id = `n_${id}`;
  const reserved = new Set([
    "end",
    "subgraph",
    "graph",
    "flowchart",
    "class",
    "classDef",
    "style",
    "click",
    "linkStyle",
    "default",
    "namespace",
  ]);
  if (reserved.has(id.toLowerCase())) id = `m_${id}`;
  return id;
}

/**
 * Escape text inside a Mermaid quoted label (`["..."]`).
 */
export function sanitizeMermaidLabel(raw: string, maxLen = 48): string {
  const cleaned = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/["`<>[\]{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

export function computeFanInMap(
  graph: Record<string, string[]>,
): Record<string, number> {
  const fanIn: Record<string, number> = {};
  for (const [src, deps] of Object.entries(graph)) {
    if (!(src in fanIn)) fanIn[src] = 0;
    for (const dep of deps) {
      fanIn[dep] = (fanIn[dep] ?? 0) + 1;
    }
  }
  return fanIn;
}
