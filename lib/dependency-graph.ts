import { buildAliasResolver, dirname, joinPath, parseJsonc, type AliasResolver } from "./resolve-aliases";
import { extractPythonImports, resolvePythonImports } from "./python-imports";
import { TraversalNode } from "./debug/types";

export interface DependencyGraph {
  [file: string]: string[];
}

interface TraversalConfig {
  maxDepth: number;
  maxNodes: number;
  prioritizeUpstream: boolean;
}

export interface BlastRadiusResult {
  targetFile: string;
  affectedDownstream: string[];
  riskScore: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
}

function extractHtmlDependencies(content: string): string[] {
  const deps: string[] = [];
  const scriptRegex = /<script[^>]*src=["']([^"']+)["']/g;
  const cssRegex = /<link\s+[^>]*href=["']([^"']+)["']/g;
  let match;

  while ((match = scriptRegex.exec(content)) !== null) {
    const filePath = match[1];
    if (
      !filePath.startsWith("http") &&
      !filePath.startsWith("//") &&
      !filePath.startsWith("mailto:") &&
      !filePath.startsWith("tel:") &&
      !filePath.startsWith("#")
    ) {
      deps.push(filePath);
    }
  }

  while ((match = cssRegex.exec(content)) !== null) {
    const filePath = match[1];
    if (
      !filePath.startsWith("http") &&
      !filePath.startsWith("//") &&
      !filePath.startsWith("mailto:") &&
      !filePath.startsWith("tel:") &&
      !filePath.startsWith("#")
    ) {
      deps.push(filePath);
    }
  }

  return deps;
}

// ─── JS/TS import specifiers ─────────────────────────────────────────────────

// Groups: 1 = "type " (import type / export type), 2 = import clause, 3 = specifier
const STATIC_IMPORT_RE = /(?:^|[^\w$.])(?:import|export)\s+(type\s+)?(?:([\w$*{},\s]+?)\s+from\s+)?['"`]([^'"`\n]+)['"`]/g;
const DYNAMIC_IMPORT_RE = /(?:^|[^\w$.])import\s*\(\s*['"`]([^'"`\n]+)['"`]\s*\)/g;
const REQUIRE_RE = /(?:^|[^\w$.])require\s*\(\s*['"`]([^'"`\n]+)['"`]\s*\)/g;

/** `{ type A, type B }` — every named import is type-only, so TS removes the import. */
function isTypeOnlyClause(clause: string | undefined): boolean {
  if (!clause) return false;
  const braces = clause.trim().match(/^\{([\s\S]*)\}$/);
  if (!braces) return false;
  const names = braces[1].split(",").map((n) => n.trim()).filter(Boolean);
  return names.length > 0 && names.every((n) => n.startsWith("type "));
}

/** Removes // and /* *\/ comments, leaving string and template literals intact. */
export function stripJsComments(content: string): string {
  return content.replace(
    /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (m) => (m.startsWith("//") || m.startsWith("/*") ? " " : m),
  );
}

/**
 * Returns every module specifier a JS/TS file imports.
 * With `runtimeOnly`, leaves out imports that don't run when the module loads:
 * type-only imports (erased by TypeScript) and dynamic import() (lazy).
 */
export function extractJsSpecifiers(source: string, runtimeOnly = false): string[] {
  const content = stripJsComments(source);
  const specs: string[] = [];
  let m: RegExpExecArray | null;

  STATIC_IMPORT_RE.lastIndex = 0;
  while ((m = STATIC_IMPORT_RE.exec(content)) !== null) {
    if (runtimeOnly && (m[1] || isTypeOnlyClause(m[2]))) continue;
    specs.push(m[3]);
  }
  if (!runtimeOnly) {
    DYNAMIC_IMPORT_RE.lastIndex = 0;
    while ((m = DYNAMIC_IMPORT_RE.exec(content)) !== null) specs.push(m[1]);
  }
  REQUIRE_RE.lastIndex = 0;
  while ((m = REQUIRE_RE.exec(content)) !== null) specs.push(m[1]);
  return specs;
}

const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".vue", ".svelte", ".css", ".html"];
const TS_FOR_JS: Record<string, string[]> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};

/** Finds the real file a resolved import path points at, trying extensions and index files. */
function resolveToActualFile(importPath: string, files: Set<string>): string | null {
  for (const base of [importPath, `src/${importPath}`]) {
    if (files.has(base)) return base;
    for (const ext of RESOLVE_EXTENSIONS) if (files.has(base + ext)) return base + ext;
    for (const ext of RESOLVE_EXTENSIONS) if (files.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
    // TypeScript ESM projects import "./x.js" for a file named x.ts.
    const dot = base.lastIndexOf(".");
    if (dot > base.lastIndexOf("/")) {
      const stem = base.slice(0, dot);
      for (const ext of TS_FOR_JS[base.slice(dot)] ?? []) if (files.has(stem + ext)) return stem + ext;
    }
  }
  return null;
}

// ─── Workspace packages (monorepos) ───────────────────────────────────────────

interface WorkspacePackage {
  dir: string;
  entries: string[];
}

function readWorkspacePackages(fileContents: { path: string; content: string }[]): Map<string, WorkspacePackage> {
  const packages = new Map<string, WorkspacePackage>();
  for (const file of fileContents) {
    if (!/(^|\/)package\.json$/.test(file.path)) continue;
    try {
      const json = parseJsonc(file.content) as Record<string, unknown>;
      if (typeof json.name !== "string") continue;
      const dir = dirname(file.path);
      const entries: string[] = [];
      for (const key of ["source", "module", "main", "types"]) {
        const value = json[key];
        if (typeof value === "string") entries.push(joinPath(dir, value));
      }
      entries.push(joinPath(dir, "src/index"), joinPath(dir, "index"));
      packages.set(json.name, { dir, entries });
    } catch {
      // Malformed package.json: ignore
    }
  }
  return packages;
}

function resolveWorkspaceImport(spec: string, packages: Map<string, WorkspacePackage>): string[] {
  if (packages.size === 0) return [];
  const parts = spec.split("/");
  const nameLength = spec.startsWith("@") ? 2 : 1;
  const pkg = packages.get(parts.slice(0, nameLength).join("/"));
  if (!pkg) return [];
  const subpath = parts.slice(nameLength).join("/");
  if (!subpath) return pkg.entries;
  return [joinPath(pkg.dir, subpath), joinPath(pkg.dir, "src", subpath)];
}

/** Folders containing a Docusaurus config; "@site/x" resolves from the nearest one. */
function docusaurusRoots(allFiles: Iterable<string>): string[] {
  const roots: string[] = [];
  for (const f of allFiles) {
    if (/(^|\/)docusaurus\.config\.[cm]?[jt]s$/.test(f)) roots.push(dirname(f));
  }
  return roots.sort((a, b) => b.length - a.length);
}

/** Candidate repo paths for one import, most likely first. */
function jsImportCandidates(
  spec: string,
  fromFile: string,
  aliases: AliasResolver,
  packages: Map<string, WorkspacePackage>,
  siteRoots: string[],
): string[] {
  const clean = spec.split("?")[0];
  if (clean.startsWith(".")) return [joinPath(dirname(fromFile), clean)];
  if (clean.startsWith("/")) return [joinPath(clean)];
  if (clean.startsWith("@site/")) {
    const root = siteRoots.find((r) => r === "" || fromFile.startsWith(r + "/")) ?? "";
    return [joinPath(root, clean.slice("@site/".length))];
  }
  return [
    ...aliases(clean, fromFile),
    ...resolveWorkspaceImport(clean, packages),
    // Bare package names ("react") can't be local files; paths might be (baseUrl).
    ...(clean.includes("/") && !clean.startsWith("@") ? [clean] : []),
  ];
}

export function injectNextJsHeuristics(graph: DependencyGraph, allFiles: string[]): DependencyGraph {
  const enhancedGraph: DependencyGraph = JSON.parse(JSON.stringify(graph));
  const directories: Record<string, string[]> = {};

  for (const file of allFiles) {
    const dir = file.split("/").slice(0, -1).join("/") || "root";
    if (!directories[dir]) directories[dir] = [];
    directories[dir].push(file);
  }

  for (const filesInDir of Object.values(directories)) {
    const layout = filesInDir.find(f => f.match(/\/layout\.(tsx|ts|jsx|js)$/));
    const page = filesInDir.find(f => f.match(/\/page\.(tsx|ts|jsx|js)$/));
    const loading = filesInDir.find(f => f.match(/\/loading\.(tsx|ts|jsx|js)$/));
    const error = filesInDir.find(f => f.match(/\/error\.(tsx|ts|jsx|js)$/));

    if (page) {
      if (!enhancedGraph[page]) enhancedGraph[page] = [];

      if (layout && !enhancedGraph[page].includes(layout)) {
        enhancedGraph[page].push(layout);
      }
      if (loading && !enhancedGraph[page].includes(loading)) {
        enhancedGraph[page].push(loading);
      }
      if (error && !enhancedGraph[page].includes(error)) {
        enhancedGraph[page].push(error);
      }
    }
  }

  return enhancedGraph;
}

export interface BuildGraphOptions {
  /**
   * Only imports that execute when a module is loaded: no type-only imports,
   * no dynamic import(), no Python imports inside functions or
   * `if TYPE_CHECKING:`. Use this graph to find real import cycles.
   */
  runtimeOnly?: boolean;
}

/**
 * Builds file → imported files for every JS/TS, HTML and Python file in
 * `fileContents`. `allFiles` lists every path in the repo, so imports of files
 * whose contents weren't read still resolve.
 */
export function buildDependencyGraph(
  fileContents: { path: string; content: string }[],
  allFiles: string[],
  options: BuildGraphOptions = {},
): DependencyGraph {
  const runtimeOnly = options.runtimeOnly ?? false;
  const graph: DependencyGraph = {};
  const fileSet = new Set(allFiles);
  for (const f of fileContents) fileSet.add(f.path);

  const aliases = buildAliasResolver(fileContents);
  const packages = readWorkspacePackages(fileContents);
  const siteRoots = docusaurusRoots(fileSet);

  for (const file of fileContents) {
    // Config files are read for alias/package data only; they are not graph nodes.
    if (/\.json$/i.test(file.path)) continue;

    let resolved: string[];

    if (file.path.endsWith(".py")) {
      resolved = resolvePythonImports(extractPythonImports(file.content, runtimeOnly), file.path, fileSet);
    } else if (file.path.endsWith(".html") || file.path.endsWith(".htm")) {
      resolved = extractHtmlDependencies(file.content)
        .map((dep) => resolveToActualFile(joinPath(dep.startsWith("/") ? "" : dirname(file.path), dep), fileSet))
        .filter((p): p is string => p !== null);
    } else {
      resolved = [];
      for (const spec of extractJsSpecifiers(file.content, runtimeOnly)) {
        for (const candidate of jsImportCandidates(spec, file.path, aliases, packages, siteRoots)) {
          const hit = resolveToActualFile(candidate, fileSet);
          if (hit) {
            resolved.push(hit);
            break;
          }
        }
      }
    }

    graph[file.path] = [...new Set(resolved)].filter((p) => p !== file.path);
  }

  // The Next.js page → layout links are conventions, not imports that run.
  return runtimeOnly ? graph : injectNextJsHeuristics(graph, allFiles);
}

export function computeFanIn(graph: DependencyGraph): Record<string, number> {
  const fanIn: Record<string, number> = {};

  for (const imports of Object.values(graph)) {
    for (const imp of imports) {
      fanIn[imp] = (fanIn[imp] || 0) + 1;
    }
  }

  return fanIn;
}

function sanitize(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, "_");
}

export function graphToMermaid(graph: DependencyGraph, entryPoints: string[]): string {
  const lines: string[] = ["graph TD"];
  const seen = new Set<string>();
  const queue = [...entryPoints];
  const fanIn = computeFanIn(graph);
  let nodes = 0;

  if (entryPoints.length === 0) {
    const potentialEntries = Object.keys(graph).filter(file => {
      const isEntry = file.includes("index.") || file.includes("main.") || file.includes("page.") || file.includes("app.");
      const isHighFanIn = (fanIn[file] || 0) > 2;
      return isEntry || isHighFanIn;
    });
    queue.push(...potentialEntries.slice(0, 3));
  }

  if (queue.length > 0) {
    lines.push("subgraph Entry");
    queue.forEach((entry) => {
      const id = sanitize(entry);
      const name = entry.split("/").pop() || entry;
      lines.push(`  ${id}["${name}"]`);
    });
    lines.push("end");
  }

  while (queue.length > 0 && nodes < 30) {
    const current = queue.shift();
    if (!current) continue;
    if (seen.has(current)) continue;
    seen.add(current);

    const deps = graph[current] || [];

    for (const dep of deps.slice(0, 5)) {
      const fromId = sanitize(current);
      const toId = sanitize(dep);

      lines.push(`  ${fromId} --> ${toId}`);

      queue.push(dep);
    }

    nodes++;
  }

  if (lines.length === 2) {
    lines.push(`  A["No dependency relationships detected"]`);
  }

  return lines.join("\n");
}

export function getBlastRadiusTargets(fanIn: Record<string, number>, limit: number = 3): { file: string; dependentsCount: number }[] {
  return Object.entries(fanIn)
    .sort(([, countA], [, countB]) => countB - countA)
    .slice(0, limit)
    .map(([file, dependentsCount]) => ({
      file,
      dependentsCount,
    }));
}

function buildReverseGraph(graph: DependencyGraph): DependencyGraph {
  const reverse: DependencyGraph = {};

  for (const [file, imports] of Object.entries(graph)) {
    for (const imp of imports) {
      if (!reverse[imp]) reverse[imp] = [];
      reverse[imp].push(file);
    }
  }

  return reverse;
}

function bfsTraversal(
  startNode: string,
  graph: DependencyGraph,
  fanIn: Record<string, number>,
  maxDepth: number,
  relationship: "upstream" | "downstream",
  visited: Set<string>
): TraversalNode[] {
  const queue: { node: string; depth: number }[] = [
    { node: startNode, depth: 0 },
  ];
  const result: TraversalNode[] = [];

  while (queue.length > 0) {
    const { node, depth } = queue.shift()!;

    if (depth >= maxDepth) continue;

    const neighbors = graph[node] || [];

    for (const neighbor of neighbors) {
      if (visited.has(neighbor)) continue;
      visited.add(neighbor);

      const distance = depth + 1;
      const fanInScore = fanIn[neighbor] || 0;

      const relevance_score = (maxDepth - distance) * (1 + Math.log(fanInScore + 1));

      result.push({
        file: neighbor,
        distance,
        fan_in: fanInScore,
        relationship,
        relevance_score,
      });

      queue.push({ node: neighbor, depth: distance });
    }
  }

  return result;
}

export function traverseFromCrash(
  crashNode: string,
  graph: DependencyGraph,
  fanIn: Record<string, number>,
  config: TraversalConfig = {
    maxDepth: 3,
    maxNodes: 15,
    prioritizeUpstream: true,
  }
): TraversalNode[] {
  const result: TraversalNode[] = [];
  const visited = new Set<string>();

  result.push({
    file: crashNode,
    distance: 0,
    fan_in: fanIn[crashNode] || 0,
    relationship: "crash_site",
    relevance_score: 1000,
  });
  visited.add(crashNode);

  const downstreamNodes = bfsTraversal(
    crashNode,
    graph,
    fanIn,
    config.maxDepth,
    "downstream",
    visited
  );

  const upstreamNodes = bfsTraversal(
    crashNode,
    buildReverseGraph(graph),
    fanIn,
    config.maxDepth,
    "upstream",
    visited
  );

  result.push(...downstreamNodes, ...upstreamNodes);
  result.sort((a, b) => b.relevance_score - a.relevance_score);

  return result.slice(0, config.maxNodes);
}

export function calculateBlastRadius(
  modifiedFiles: string[],
  reverseDependencyGraph: Record<string, string[]>
): BlastRadiusResult[] {
  const results: BlastRadiusResult[] = [];

  for (const file of modifiedFiles) {
    const affected = new Set<string>();
    const queue = [file];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const dependents = reverseDependencyGraph[current] || [];

      for (const dep of dependents) {
        if (!affected.has(dep)) {
          affected.add(dep);
          queue.push(dep);
        }
      }
    }

    const affectedArray = Array.from(affected);
    let risk: BlastRadiusResult["riskScore"] = "LOW";

    if (affectedArray.length > 20) risk = "CRITICAL";
    else if (affectedArray.length > 10) risk = "HIGH";
    else if (affectedArray.length > 3) risk = "MEDIUM";

    results.push({
      targetFile: file,
      affectedDownstream: affectedArray,
      riskScore: risk,
    });
  }

  return results.sort((a, b) => b.affectedDownstream.length - a.affectedDownstream.length);
}

// ─────────────────────────────────────────────────────────────────────────────
// DEPTH-BASED FILE SELECTION
// ─────────────────────────────────────────────────────────────────────────────

export interface DepthBatchResult {
  files: string[];
  depthMap: Record<string, number>;
  layerSizes: number[];
}

export function getFilesByDepth(
  graph: DependencyGraph,
  entryPoints: string[],
  maxDepth = 3,
  maxNodes = 60,
  fallbackRanked: string[] = [],
): DepthBatchResult {
  const depthMap: Record<string, number> = {};
  const layerSizes: number[] = [];

  let seeds = entryPoints.filter((ep) => ep in graph);

  if (seeds.length === 0) {
    const fanIn = computeFanIn(graph);
    seeds = Object.entries(fanIn)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 5)
      .map(([f]) => f);
  }

  const visited = new Set<string>();
  let currentLayer = seeds.filter((s) => {
    if (visited.has(s)) return false;
    visited.add(s);
    return true;
  });

  for (const seed of currentLayer) depthMap[seed] = 0;

  for (let depth = 1; depth <= maxDepth; depth++) {
    if (currentLayer.length === 0) break;

    const nextLayer: string[] = [];

    for (const node of currentLayer) {
      const deps = graph[node] ?? [];
      for (const dep of deps) {
        if (!visited.has(dep)) {
          visited.add(dep);
          depthMap[dep] = depth;
          nextLayer.push(dep);
        }
      }
    }

    layerSizes.push(nextLayer.length);
    currentLayer = nextLayer;
  }

  const files = Array.from(visited);

  if (files.length < maxNodes) {
    for (const f of fallbackRanked) {
      if (files.length >= maxNodes) break;
      if (!visited.has(f)) {
        files.push(f);
        depthMap[f] = maxDepth + 1;
      }
    }
  }

  return {
    files: files.slice(0, maxNodes),
    depthMap,
    layerSizes,
  };
}