// lib/design/layers.ts
// Shared file-to-layer classification and Mermaid syntax sanitization helpers
// for deterministic HLD and LLD diagram generation.

export type ArchLayerId =
  | "entry"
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
    label: "Presentation & Entry Points",
    shortLabel: "entry",
    order: 0,
    color: "#38bdf8",
  },
  api: {
    id: "api",
    label: "API & Transport",
    shortLabel: "api",
    order: 1,
    color: "#a78bfa",
  },
  service: {
    id: "service",
    label: "Core & Services",
    shortLabel: "service",
    order: 2,
    color: "#34d399",
  },
  data: {
    id: "data",
    label: "Data & Schemas",
    shortLabel: "data",
    order: 3,
    color: "#fbbf24",
  },
  lib: {
    id: "lib",
    label: "Shared Lib & Utils",
    shortLabel: "lib",
    order: 4,
    color: "#94a3b8",
  },
  infra: {
    id: "infra",
    label: "Config & Scripts",
    shortLabel: "infra",
    order: 5,
    color: "#64748b",
  },
  other: {
    id: "other",
    label: "Modules",
    shortLabel: "module",
    order: 6,
    color: "#64748b",
  },
};

export function isTestOrDocFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const base = lower.split("/").pop() ?? lower;

  if (
    lower.includes("/__tests__/") ||
    lower.includes("/tests/") ||
    lower.includes("/test/") ||
    lower.startsWith("tests/") ||
    lower.startsWith("test/")
  ) {
    return true;
  }

  if (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(base) ||
    base.startsWith("test_") ||
    base.endsWith("_test.py") ||
    base.endsWith("_test.go") ||
    base.endsWith("_spec.rb")
  ) {
    return true;
  }

  if (/\.(md|mdx|txt|rst|json|ya?ml|toml|lock|csv|svg|png|jpg|jpeg|gif|ico|css|scss)$/i.test(base)) {
    return true;
  }

  return false;
}

export function classifyLayer(
  filePath: string,
  entryPointSet: ReadonlySet<string> = new Set(),
): ArchLayerId {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
  const lower = normalized.toLowerCase();
  const segments = lower.split("/");
  const base = segments[segments.length - 1] ?? lower;

  // API / transport layer (checked before entry so app/api/* lands in api)
  if (
    segments.includes("api") ||
    segments.includes("routes") ||
    segments.includes("routers") ||
    segments.includes("controllers") ||
    segments.includes("endpoints") ||
    segments.includes("handlers") ||
    segments.includes("webhooks") ||
    /(^|_)(api|route|router|controller|handler|webhook|middleware)\./.test(base) ||
    base === "route.ts" ||
    base === "route.js"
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
    /(^|_|-)(schema|schemas|model|models|db|database|repo|repository|storage|localstorage|supabase|redis|store)\./.test(
      base,
    )
  ) {
    return "data";
  }

  // Presentation / UI / explicit entry points
  if (
    entryPointSet.has(filePath) ||
    segments.includes("components") ||
    segments.includes("pages") ||
    segments.includes("views") ||
    segments.includes("templates") ||
    segments.includes("ui") ||
    segments.includes("screens") ||
    /\.(tsx|jsx|vue|svelte)$/.test(base) ||
    /^(page|layout|index|main|app|server)\.(ts|js|py|go|rs)$/.test(base)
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
    segments.includes("workflow") ||
    segments.includes("algorithms") ||
    segments.includes("agents") ||
    segments.includes("hooks") ||
    segments.includes("analysis") ||
    segments.includes("debug") ||
    segments.includes("live") ||
    segments.includes("chat") ||
    /(service|pipeline|engine|generator|analyzer|analysis|parser|ranker|builder|worker|processor|runner)\./.test(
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
    /(util|utils|helper|helpers|common|shared|types|config|constants|format|validate)\./.test(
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

export function fileBaseName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  return normalized.split("/").pop() ?? normalized;
}

export function shortDirName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx > -1 ? normalized.slice(0, idx) : ".";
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
