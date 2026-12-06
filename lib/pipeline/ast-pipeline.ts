// lib/pipeline/ast-pipeline.ts

import {
  parseRepoUrl,
  fetchRepoMeta,
  fetchRepoTree,
  fetchFileContent,
  fetchLatestCommitSha,
} from "@/lib/github";
import { fetchRepoSnapshot, SnapshotError, type RepoSnapshot } from "@/lib/github/snapshot";
import { isAliasConfigFile } from "@/lib/resolve-aliases";
import { detectEntryPoints, isRunnableScript } from "@/lib/entry-points";
import { findImportCycles } from "@/lib/algorithms/cycles";
import { extractSymbols } from "@/lib/chat/retrieval";
import { classifyAndScoreFiles, getTopFiles } from "@/lib/repo-parser";
import {
  buildDependencyGraph,
  computeFanIn,
  graphToMermaid,
  getBlastRadiusTargets,
  getFilesByDepth,
} from "@/lib/dependency-graph";
import { calculateHealthGrade, countHubFiles } from "@/lib/analyzer/health";
import {
  shouldSkipFile,
  filterGraphFiles,
  isGraphNode,
  detectRepoType,
  assessGraphQuality,
} from "@/lib/file-filter";
import { computeBetweenness } from "@/lib/algorithms/betweenness";
import {
  analyzeCFGBatch,
  cfgResultsToLLMSummary,
  type CFGResult,
} from "@/lib/cfg-builder";

// Matched against whole folder names, so "lib/buildGraph.ts" or
// "src/distance.ts" are not mistaken for build output.
const IGNORE_DIRECTORIES = new Set([
  "node_modules", "dist", "build", ".next", ".git", "coverage",
  "__pycache__", ".yarn", "vendor",
]);

const IGNORE_FILENAMES = new Set([
  "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "repomix-output.xml",
]);

const IGNORE_EXTENSIONS = [
  ".png", ".jpg", ".jpeg", ".gif", ".svg", ".ico",
  ".lock", ".min.js", ".map", ".woff", ".woff2",
] as const;

const CONFIG_FILE_PATTERN = /\.(json|md|ya?ml|config\.(js|mjs|ts|cjs))$/i;
const TEST_FILE_PATTERN   = /\.(test|spec)\.[jt]sx?$/i;
const TEST_DIR_PATTERN    = /__(tests|mocks)__\//i;

const MAX_LOCAL_FILES       = 300;
const MAX_LOCAL_SIZE_BYTES  = 2_000_000;
const MAX_FETCH_CONCURRENCY = 6;
const FETCH_TIMEOUT_MS      = 8_000;
const MAX_FILE_LINES        = 500;
const MAX_FILES_TO_FETCH    = 60;   // fallback path only (one request per file)
const MAX_CONFIG_FILES      = 20;   // fallback path: tsconfig/jsconfig/package.json
const MAX_FILES_IN_RESULT   = 20;
const MAX_CYCLES_IN_RESULT  = 50;
// Source files are read for their imports up to this size. Bigger files used to
// be dropped entirely, which hid everything they import (e.g. a 370 KB App.tsx).
const MAX_SOURCE_FILE_BYTES = 1_000_000;
const MAX_CFG_FILE_CHARS    = 100_000;
const LARGE_FILE_BYTES      = 15_000;
const BLAST_RADIUS_TOP_N    = 3;
const COVERAGE_GAP_TOP_N    = 10;
const TOP_FILES_FOR_GROQ    = 20;
const MAX_DEPTH_TRAVERSAL   = 3;
const MAX_DEPTH_NODES       = 60;
const CFG_TOP_N_FILES       = 5;

const PAGERANK_ITERATIONS     = 20;
const PAGERANK_DAMPING_FACTOR = 0.85;
const PAGERANK_WEIGHT         = 0.7;
const FANIN_WEIGHT            = 0.3;

export type PipelineErrorCode =
  | "INVALID_REPO_URL"
  | "TOO_MANY_FILES"
  | "PAYLOAD_TOO_LARGE"
  | "NO_FILES_FOUND"
  | "FETCH_TIMEOUT";
  // NOTE: NON_JS_REPO removed — all languages are now supported.
  // Sparse graphs show folder structure + metrics instead of failing.

export class PipelineError extends Error {
  public readonly code: PipelineErrorCode;
  constructor(code: PipelineErrorCode, message: string) {
    super(message);
    this.name = "PipelineError";
    this.code = code;
    Object.setPrototypeOf(this, PipelineError.prototype);
  }
}

export interface FileContent {
  path: string;
  content: string;
}

export interface FileMetric {
  path: string;
  size: number;
}

export interface CoverageGap {
  file: string;
  fanIn: number;
  isTested: boolean;
  testFiles: string[];
  riskScore: number;
  pageRankScore: number;
}

export type TestCoverageMap = Record<
  string,
  { isTested: boolean; testFiles: string[] }
>;

export interface AnalysisCoverage {
  /** tarball = whole repo in one request; api = per-file fallback; upload = local files */
  source: "tarball" | "api" | "upload";
  filesInRepo: number;
  /** JS/TS/Python/HTML files whose imports were read */
  sourceFilesRead: number;
  /** True if some source files were not read because of size limits */
  truncated: boolean;
}

export interface PipelineResult {
  owner: string;
  repo: string;
  /** Cache key. Holds the commit SHA (kept under this name for existing callers). */
  branch: string;
  commitSha: string;
  defaultBranch: string;
  /** From GitHub's repo metadata. Private results are kept out of public badges/pages. */
  isPrivate: boolean;
  description: string;
  stars: number;
  language: string;
  totalFiles: number;
  entryPoints: string[];
  /** Every file loaded directly by a framework/tool; used for dead-code detection. */
  allEntryPoints: string[];
  dependencyGraph: Record<string, string[]>;
  fanIn: Record<string, number>;
  mermaidDiagram: string;
  fileContents: FileContent[];
  fileMetrics: FileMetric[];
  healthMetrics: ReturnType<typeof calculateHealthGrade>;
  /** Groups of files that import each other in a loop. */
  importCycles: string[][];
  /** path → comma-separated top-level names, so repo chat can find files by function name. */
  symbolIndex: Record<string, string>;
  /** Not stored any more (nothing reads it; it was ~12% of the result). */
  testCoverageMap?: TestCoverageMap;
  coverageGaps: CoverageGap[];
  topFilesForGroq: Array<{ path: string; role: string }>;
  blastRadiusTargets: string[];
  pageRankScores: Record<string, number>;
  betweennessScores: Record<string, number>;
  cfgFindings: CFGResult[];
  cfgSummary: string;
  // Graph quality metadata — used by UI to decide what to render
  graphQuality: {
    isUseful: boolean;
    connectedness: number;
    diagnosis: string;
    edgeCount: number;
  };
  analysisCoverage: AnalysisCoverage;
  analysis: null;
  cached?: true;
}

export interface PipelineParams {
  repoUrl: string;
  githubToken: string;
  isLocal?: boolean;
  localFiles?: unknown[];
  checkCache?: (commitSha: string) => Promise<PipelineResult | null | undefined>;
}

class Semaphore {
  private permits: number;
  private readonly queue: Array<() => void> = [];

  constructor(permits: number) {
    this.permits = permits;
  }

  acquire(): Promise<void> {
    return new Promise<void>((resolve) => {
      if (this.permits > 0) {
        this.permits--;
        resolve();
      } else {
        this.queue.push(resolve);
      }
    });
  }

  release(): void {
    const next = this.queue.shift();
    if (next) next();
    else this.permits++;
  }
}

// FIX 4: Removed the unnecessary `as Promise<T>` cast.
// `.finally()` already preserves the resolved type, so the assertion was dead code.
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timerId = setTimeout(() => {
      reject(new PipelineError("FETCH_TIMEOUT", `Timed out after ${ms}ms`));
    }, ms);
  });
  return Promise.race([promise, deadline]).finally(() => {
    clearTimeout(timerId);
  });
}

function isIgnoredFile(path: string): boolean {
  const segments = path.split("/");
  const filename = segments[segments.length - 1];
  return (
    segments.slice(0, -1).some((s) => IGNORE_DIRECTORIES.has(s)) ||
    IGNORE_FILENAMES.has(filename) ||
    IGNORE_EXTENSIONS.some((ext) => path.endsWith(ext))
  );
}

/** Which files from the repository archive we keep in memory. */
export function wantsContent(path: string, size: number): boolean {
  if (isIgnoredFile(path) || shouldSkipFile(path) || size > MAX_SOURCE_FILE_BYTES) return false;
  if (isGraphNode(path)) return true;
  // Configs are small; cap them like before so a huge generated JSON isn't read.
  return (isAliasConfigFile(path) || /(^|\/)package\.json$/.test(path)) && !shouldSkipFile(path, size);
}

/**
 * Picks the file contents stored with the result (used for the AI summary and
 * test generation), in the order given, then any other source files.
 */
function selectResultFiles(all: FileContent[], orderedPaths: string[]): FileContent[] {
  const byPath = new Map(all.map((f) => [f.path, f]));
  const chosen: FileContent[] = [];
  const seen = new Set<string>();
  const rest = all.filter((f) => isGraphNode(f.path)).map((f) => f.path);
  for (const path of [...orderedPaths, ...rest]) {
    const file = byPath.get(path);
    if (!file || seen.has(path)) continue;
    seen.add(path);
    chosen.push({ path, content: truncateToLines(file.content, MAX_FILE_LINES) });
    if (chosen.length >= MAX_FILES_IN_RESULT) break;
  }
  return chosen;
}

function isConfigFile(path: string): boolean {
  return CONFIG_FILE_PATTERN.test(path);
}

function isTestFile(path: string): boolean {
  return TEST_FILE_PATTERN.test(path) || TEST_DIR_PATTERN.test(path);
}

function getSourcePathFromTest(testPath: string): string {
  return testPath
    .replace(/\.(test|spec)(\.[jt]sx?)$/i, "$2")
    .replace(TEST_DIR_PATTERN, "");
}

// FIX 3: Removed the redundant `endsWith("index.html")` check.
// `endsWith(".html")` already matches "index.html", so the first branch
// could never independently fire and was dead code.
function boostEntryPointScores(
  files: Array<{ path: string; role: string; score: number }>,
): void {
  for (const file of files) {
    if (file.path.endsWith(".html")) {
      file.role   = "entry";
      file.score += 500;
    }
  }
}

// FIX 2: Always write the source key to `sanitized`, even when every target
// was a config file and `validTargets` ends up empty.
//
// Original condition:
//   if (validTargets.length > 0 || targets.length === 0) { ... }
//
// This silently dropped source nodes whose targets were ALL config files,
// making the graph inconsistent: nodes that appear only as *targets* get
// added back as isolated nodes in the loop below, but *source-only* nodes
// that lost all their edges were erased entirely.  All sources should be
// preserved (as isolated nodes when necessary) so the graph is complete.
function sanitizeDependencyGraph(
  graph: Record<string, string[]>,
): Record<string, string[]> {
  const sanitized: Record<string, string[]> = {};

  for (const [source, targets] of Object.entries(graph)) {
    if (isConfigFile(source)) continue;
    const validTargets = targets.filter((t) => !isConfigFile(t));
    // Always keep the source; strip config-file targets but don't drop the node.
    sanitized[source] = validTargets;
  }

  const allTargets = new Set(Object.values(sanitized).flat());
  for (const target of allTargets) {
    if (!sanitized[target]) sanitized[target] = [];
  }

  return sanitized;
}

function generateTestCoverageMap(allPaths: string[]): TestCoverageMap {
  const coverageMap: TestCoverageMap = {};
  const testFiles: string[] = [];

  for (const path of allPaths) {
    if (isTestFile(path)) {
      testFiles.push(path);
    } else {
      coverageMap[path] = { isTested: false, testFiles: [] };
    }
  }

  for (const testPath of testFiles) {
    const presumedSource = getSourcePathFromTest(testPath);
    const entry = coverageMap[presumedSource];
    if (entry) {
      entry.isTested = true;
      entry.testFiles.push(testPath);
    }
  }

  return coverageMap;
}

function truncateToLines(text: string, maxLines: number): string {
  let lineCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      lineCount++;
      if (lineCount === maxLines) return text.substring(0, i + 1);
    }
  }
  return text;
}

// FIX 1: Replaced `Math.max(...values)` / `Math.min(...values)` with
// reduce-based equivalents.
//
// Spread syntax passes every element as a function argument.  For large
// repos the `values` array can hold thousands of entries, which exceeds
// the JavaScript engine's call-stack argument limit and throws:
//   "RangeError: Maximum call stack size exceeded"
// Using `reduce` iterates the array without touching the call stack.
function computePageRank(
  graph: Record<string, string[]>,
  iterations    = PAGERANK_ITERATIONS,
  dampingFactor = PAGERANK_DAMPING_FACTOR,
): Record<string, number> {
  const nodes = Object.keys(graph);
  const N     = nodes.length;
  if (N === 0) return {};

  const reverseGraph: Record<string, string[]> = {};
  for (const node of nodes) reverseGraph[node] = [];

  for (const [src, targets] of Object.entries(graph)) {
    for (const target of targets) {
      if (!reverseGraph[target]) reverseGraph[target] = [];
      reverseGraph[target].push(src);
    }
  }

  let rank: Record<string, number> = {};
  for (const node of nodes) rank[node] = 1 / N;

  for (let i = 0; i < iterations; i++) {
    let danglingMass = 0;
    for (const node of nodes) {
      if ((graph[node]?.length ?? 0) === 0) danglingMass += rank[node];
    }

    const next: Record<string, number> = {};
    for (const node of nodes) {
      let incoming = 0;
      for (const src of reverseGraph[node] ?? []) {
        const outDegree = graph[src]?.length;
        if (outDegree) incoming += rank[src] / outDegree;
      }
      next[node] =
        (1 - dampingFactor) / N +
        dampingFactor * (incoming + danglingMass / N);
    }
    rank = next;
  }

  const values = Object.values(rank);
  // Safe for arbitrarily large graphs — no call-stack argument blowup.
  const max = values.reduce((a, b) => (b > a ? b : a), -Infinity);
  const min = values.reduce((a, b) => (b < a ? b : a),  Infinity);
  const range = max - min || 1;

  const normalized: Record<string, number> = {};
  for (const [node, r] of Object.entries(rank)) {
    normalized[node] = Math.round(((r - min) / range) * 100);
  }
  return normalized;
}

function computeCoverageGaps(
  fanIn: Record<string, number>,
  testCoverageMap: TestCoverageMap,
  topN: number,
  pageRank: Record<string, number>,
): CoverageGap[] {
  return Object.entries(fanIn)
    .map(([filePath, fanInScore]) => {
      const coverage = testCoverageMap[filePath] ?? {
        isTested: false,
        testFiles: [],
      };
      const pr       = pageRank[filePath] ?? 0;
      const rawScore = pr * PAGERANK_WEIGHT + fanInScore * FANIN_WEIGHT;
      const riskScore = coverage.isTested ? 0 : Math.round(rawScore);
      return {
        file: filePath,
        fanIn: fanInScore,
        isTested: coverage.isTested,
        testFiles: coverage.testFiles,
        riskScore,
        pageRankScore: pr,
      };
    })
    .filter((gap) => gap.riskScore > 0)
    .sort((a, b) => b.riskScore - a.riskScore)
    .slice(0, topN);
}

function coerceLocalFiles(raw: unknown[]): FileContent[] {
  return raw
    .filter(
      (f): f is { path: string; content: string } =>
        typeof f === "object" &&
        f !== null &&
        typeof (f as Record<string, unknown>).path === "string" &&
        typeof (f as Record<string, unknown>).content === "string",
    )
    .map((f) => ({
      path: f.path.replace(/\.\.[/\\]/g, "").replace(/^[/\\]+/, ""),
      content: f.content,
    }))
    .filter((f) => f.path.length > 0);
}

async function fetchFilesWithConcurrencyLimit(
  files: Array<{ path: string; role: string }>,
  owner: string,
  repo: string,
  githubToken: string,
): Promise<FileContent[]> {
  const semaphore = new Semaphore(MAX_FETCH_CONCURRENCY);

  const settled = await Promise.allSettled(
    files.map(async (file): Promise<FileContent> => {
      await semaphore.acquire();
      try {
        const raw = await withTimeout(
          fetchFileContent(owner, repo, file.path, githubToken),
          FETCH_TIMEOUT_MS,
        );
        return {
          path: file.path,
          content: truncateToLines(raw, MAX_FILE_LINES),
        };
      } finally {
        semaphore.release();
      }
    }),
  );

  return settled
    .filter(
      (r): r is PromiseFulfilledResult<FileContent> =>
        r.status === "fulfilled",
    )
    .map((r) => r.value);
}

export async function runAstPipeline(
  params: PipelineParams,
): Promise<PipelineResult> {
  const { repoUrl, githubToken, isLocal, localFiles, checkCache } = params;

  let allFileContents: FileContent[] = [];
  let owner         = "Local";
  let repo          = "Project";
  let commitSha     = "local-upload";
  let defaultBranch = "local";
  let isPrivate     = false;
  let description   = "Locally uploaded codebase";
  let stars         = 0;
  let language      = "Mixed";
  let filteredPaths: string[]   = [];
  let fileMetrics: FileMetric[] = [];
  let coverage: AnalysisCoverage = {
    source: "upload",
    filesInRepo: 0,
    sourceFilesRead: 0,
    truncated: false,
  };

  if (isLocal && localFiles != null) {
    if (localFiles.length > MAX_LOCAL_FILES) {
      throw new PipelineError(
        "TOO_MANY_FILES",
        `Codebase too large. Max ${MAX_LOCAL_FILES} files.`,
      );
    }

    const coerced   = coerceLocalFiles(localFiles);
    const totalSize = coerced.reduce((acc, f) => acc + f.content.length, 0);

    if (totalSize > MAX_LOCAL_SIZE_BYTES) {
      throw new PipelineError(
        "PAYLOAD_TOO_LARGE",
        `Codebase exceeds ${MAX_LOCAL_SIZE_BYTES / 1_000_000}MB limit.`,
      );
    }

    allFileContents = coerced;
    filteredPaths   = coerced.map((f) => f.path);
    fileMetrics     = coerced.map((f) => ({
      path: f.path,
      size: f.content.length,
    }));

    const localRepoType = detectRepoType(filteredPaths);
    language = localRepoType.language;
    if (localRepoType.reason) {
      console.info(`[ast-pipeline] Local repo note: ${localRepoType.reason}`);
    }
    coverage = {
      source: "upload",
      filesInRepo: coerced.length,
      sourceFilesRead: coerced.filter((f) => isGraphNode(f.path)).length,
      truncated: false,
    };

  } else {
    const parsed = parseRepoUrl(repoUrl);
    if (!parsed) {
      throw new PipelineError("INVALID_REPO_URL", "Invalid GitHub URL.");
    }

    owner = parsed.owner;
    repo  = parsed.repo;

    const meta = await fetchRepoMeta(owner, repo, githubToken);

    defaultBranch = String(meta.default_branch);
    isPrivate     = meta.private === true;
    description   = String(meta.description     ?? "");
    stars         = Number(meta.stargazers_count ?? 0);
    language      = String(meta.language         ?? "");

    // Cache key = the commit the default branch points to, so every new
    // commit produces a fresh analysis. Falls back to the branch name only if
    // GitHub can't be asked (old behaviour).
    commitSha =
      (await fetchLatestCommitSha(owner, repo, defaultBranch, githubToken)) ?? defaultBranch;

    if (checkCache) {
      try {
        const cached = await checkCache(commitSha);
        if (cached) return { ...cached, cached: true };
      } catch (err) {
        console.warn("[ast-pipeline] Cache check failed, continuing fresh:", err);
      }
    }

    // ── Preferred: whole repository in one request ─────────────────────────
    let snapshot: RepoSnapshot | null = null;
    try {
      snapshot = await fetchRepoSnapshot({
        owner,
        repo,
        ref: commitSha,
        token: githubToken,
        wantContent: wantsContent,
      });
    } catch (err) {
      const reason = err instanceof SnapshotError ? err.reason : "unknown";
      console.warn(
        `[ast-pipeline] Tarball unavailable (${reason}); falling back to per-file fetch:`,
        err instanceof Error ? err.message : err,
      );
    }

    if (snapshot) {
      const validFiles = snapshot.entries.filter(
        // No size limit here: big files still count in metrics and the graph.
        (f) => !isIgnoredFile(f.path) && !shouldSkipFile(f.path),
      );
      filteredPaths = validFiles.map((f) => f.path);
      fileMetrics   = validFiles.map((f) => ({ path: f.path, size: f.size }));
      allFileContents = snapshot.files;
      coverage = {
        source: "tarball",
        filesInRepo: snapshot.entries.length,
        sourceFilesRead: snapshot.files.filter((f) => isGraphNode(f.path)).length,
        truncated: snapshot.truncated,
      };
    } else {
      // ── Fallback: tree + the highest-scoring files, one request each ───────
      const treeData = await fetchRepoTree(owner, repo, commitSha, githubToken);
      const treeBlobs = (
        treeData.tree as Array<{ type: string; path: string; size?: number }>
      ).filter((f) => f.type === "blob");
      const rawTreeFiles = treeBlobs.filter((f) => !isIgnoredFile(f.path));

      const validFiles = rawTreeFiles.filter(
        (f) => !shouldSkipFile(f.path),
      );

      filteredPaths = validFiles.map((f) => f.path);
      fileMetrics   = validFiles.map((f) => ({
        path: f.path,
        size: f.size ?? 0,
      }));

      const scoredFiles = classifyAndScoreFiles(filteredPaths);
      boostEntryPointScores(scoredFiles);
      const topFiles = getTopFiles(scoredFiles, MAX_DEPTH_NODES);

      // Alias configs and package manifests are tiny but decide how imports resolve.
      const configFiles = filteredPaths
        .filter((p) => isAliasConfigFile(p) || /(^|\/)package\.json$/.test(p))
        .slice(0, MAX_CONFIG_FILES)
        .map((path) => ({ path, role: "config" }));

      const graphCandidates = [
        ...configFiles,
        ...filterGraphFiles(topFiles.slice(0, MAX_FILES_TO_FETCH)).map((f) => ({
          path: f.path,
          role: (f as { path: string; role: string; score: number }).role,
        })),
      ];

      allFileContents = await fetchFilesWithConcurrencyLimit(
        graphCandidates,
        owner,
        repo,
        githubToken,
      );

      const graphFilesInRepo = filteredPaths.filter((p) => isGraphNode(p)).length;
      const graphFilesRead   = allFileContents.filter((f) => isGraphNode(f.path)).length;
      coverage = {
        source: "api",
        filesInRepo: treeBlobs.length,
        sourceFilesRead: graphFilesRead,
        truncated: graphFilesRead < graphFilesInRepo,
      };
    }

    const repoType = detectRepoType(filteredPaths);
    language = repoType.language; // use detected language, not GitHub's guess
    if (repoType.reason) {
      console.info(`[ast-pipeline] Repo note: ${repoType.reason}`);
    }
  }

  if (allFileContents.length === 0) {
    throw new PipelineError(
      "NO_FILES_FOUND",
      "No readable source files found.",
    );
  }

  const scoredAllFiles = classifyAndScoreFiles(filteredPaths);
  boostEntryPointScores(scoredAllFiles);

  // Headline entry points: real app entries first; HTML files (often templates)
  // only lead when the repo has nothing else, e.g. a static site.
  const entryCandidates = scoredAllFiles.filter((f) => f.role === "entry");
  const codeEntries = entryCandidates.filter((f) => !/\.html?$/.test(f.path));
  const entryPoints = [
    ...codeEntries.sort((a, b) => b.score - a.score),
    ...entryCandidates.filter((f) => /\.html?$/.test(f.path)),
  ]
    .slice(0, 5)
    .map((f) => f.path);

  const rawGraph        = buildDependencyGraph(allFileContents, filteredPaths);
  const dependencyGraph = sanitizeDependencyGraph(rawGraph);
  const fanIn           = computeFanIn(dependencyGraph);
  const mermaidDiagram  = graphToMermaid(dependencyGraph, entryPoints);
  const blastRadiusTargets = getBlastRadiusTargets(fanIn, BLAST_RADIUS_TOP_N);

  // Every file a framework or tool loads directly — dead-code detection
  // walks the graph from all of these, not just the 5 shown in the UI.
  const packageJsons   = allFileContents.filter((f) => /(^|\/)package\.json$/.test(f.path));
  const runnable       = allFileContents.filter((f) => isRunnableScript(f.path, f.content)).map((f) => f.path);
  const allEntryPoints = detectEntryPoints(Object.keys(dependencyGraph), packageJsons, runnable);
  // Cycles only count imports that run at load time (not `import type`,
  // dynamic import() or Python imports inside functions / TYPE_CHECKING).
  const runtimeGraph   = sanitizeDependencyGraph(
    buildDependencyGraph(allFileContents, filteredPaths, { runtimeOnly: true }),
  );
  const importCycles   = findImportCycles(runtimeGraph);

  // ── Graph quality assessment ──────────────────────────────────────────
  const graphQualityResult = assessGraphQuality(dependencyGraph);
  const graphQuality = {
    isUseful:      graphQualityResult.isUseful,
    connectedness: graphQualityResult.connectedness,
    diagnosis:     graphQualityResult.diagnosis,
    edgeCount:     graphQualityResult.edgeCount,
  };

  const largeFilesCount = fileMetrics.filter(
    (f) => f.size > LARGE_FILE_BYTES,
  ).length;

  const healthMetrics = calculateHealthGrade({
    totalFiles: filteredPaths.length,
    circularDependencies: importCycles.length,
    hubFiles: countHubFiles(dependencyGraph),
    largeFilesCount,
    graphAvailable: graphQuality.edgeCount > 0,
  });

  const testCoverageMap = generateTestCoverageMap(filteredPaths);
  const pageRankScores  = computePageRank(dependencyGraph);
  const coverageGaps    = computeCoverageGaps(
    fanIn,
    testCoverageMap,
    COVERAGE_GAP_TOP_N,
    pageRankScores,
  );

  const fallbackRanked = getTopFiles(scoredAllFiles, MAX_DEPTH_NODES).map(
    (f) => f.path,
  );

  const depthBatch = getFilesByDepth(
    dependencyGraph,
    entryPoints,
    MAX_DEPTH_TRAVERSAL,
    MAX_DEPTH_NODES,
    fallbackRanked,
  );

  const topFilesForGroq = depthBatch.files
    .slice(0, TOP_FILES_FOR_GROQ)
    .map((path) => {
      const scored = scoredAllFiles.find((f) => f.path === path);
      return { path, role: scored?.role ?? "source" };
    });

  const betweennessResult = computeBetweenness(dependencyGraph, true);
  // Rounded and zeros dropped to keep stored results small; the UI's lowest
  // threshold is 0.01, and a missing file reads as 0.
  const betweennessScores: Record<string, number> = Object.fromEntries(
    [...betweennessResult.scores]
      .map(([file, score]) => [file, Math.round(score * 10_000) / 10_000] as const)
      .filter(([, score]) => score > 0),
  );

  // CFG analysis only makes sense for JS/TS files
  const cfgFindings = analyzeCFGBatch(
    allFileContents.filter(
      (f) => /\.[jt]sx?$/.test(f.path) && f.content.length <= MAX_CFG_FILE_CHARS,
    ),
    pageRankScores,
    CFG_TOP_N_FILES,
  );
  const cfgSummary = cfgResultsToLLMSummary(cfgFindings);

  const symbolIndex: Record<string, string> = {};
  for (const f of allFileContents) {
    if (!(f.path in dependencyGraph)) continue;
    const names = extractSymbols(f.path, f.content);
    if (names.length) symbolIndex[f.path] = names.join(",");
  }

  return {
    owner,
    repo,
    branch:      commitSha,
    commitSha,
    defaultBranch,
    isPrivate,
    description,
    stars,
    language,
    totalFiles:  filteredPaths.length,
    entryPoints,
    allEntryPoints,
    dependencyGraph,
    fanIn,
    mermaidDiagram,
    fileContents: selectResultFiles(allFileContents, [
      ...topFilesForGroq.map((f) => f.path),
      ...coverageGaps.map((g) => g.file),
      ...Object.entries(pageRankScores)
        .sort(([, a], [, b]) => b - a)
        .map(([path]) => path),
    ]),
    fileMetrics,
    healthMetrics,
    importCycles: importCycles.slice(0, MAX_CYCLES_IN_RESULT),
    symbolIndex,
    coverageGaps,
    topFilesForGroq,
    blastRadiusTargets: blastRadiusTargets.map((t) => t.file),
    pageRankScores,
    betweennessScores,
    cfgFindings,
    cfgSummary,
    graphQuality,
    analysisCoverage: coverage,
    analysis: null,
  };
}
