// lib/design/lld-builder.ts
// Multi-stage deterministic Low-Level Design (LLD) Mermaid classDiagram builder:
//   1. Filter non-code / test / trivial package-marker files (__init__.py, version.py)
//   2. Partition by runtime island & classify refined UML stereotypes
//   3. Quota-based selection across runtimes & layers (prevents crowding)
//   4. Sort public symbols before private `_` helpers with accurate +/- visibility
//   5. Emit dashed `..>` UML dependency edges and an explicit truncation manifest

import type { RepoData } from "@/lib/types/analyze";
import {
  RUNTIME_ISLANDS,
  type ArchLayerId,
  type RuntimeIslandId,
  buildRuntimeContext,
  classifyLayer,
  classifyStereotype,
  computeFanInMap,
  detectRuntime,
  fileBaseName,
  isNonCodeOrTestFile,
  isTrivialModuleFile,
  normalizeRepoPath,
  sanitizeMermaidId,
} from "./layers";

export interface LLDModuleSummary {
  path: string;
  name: string;
  classId: string;
  runtime: RuntimeIslandId;
  runtimeLabel: string;
  layer: ArchLayerId;
  stereotype: string;
  symbols: string[];
  publicSymbolCount: number;
  privateSymbolCount: number;
  fanIn: number;
  fanOut: number;
  role?: string;
}

export interface LLDTruncationManifest {
  shownCount: number;
  totalCandidateCount: number;
  omittedCount: number;
  foldedTrivialCount: number;
  excludedNonCodeCount: number;
  omittedByLayer: Record<string, number>;
}

export interface LLDResult {
  mermaid: string;
  modules: LLDModuleSummary[];
  edgeCount: number;
  symbolCount: number;
  manifest: LLDTruncationManifest;
  isEmpty: boolean;
}

const DEFAULT_MAX_MODULES = 10;
const MAX_SYMBOLS_PER_MODULE = 6;

interface ParsedSymbol {
  name: string;
  isPrivate: boolean;
  isConstant: boolean;
  isTypeOrClass: boolean;
}

function parseSymbols(raw: string | undefined): {
  selected: ParsedSymbol[];
  publicCount: number;
  privateCount: number;
} {
  if (!raw) return { selected: [], publicCount: 0, privateCount: 0 };

  const seen = new Set<string>();
  const all: ParsedSymbol[] = [];

  for (const part of raw.split(",")) {
    const cleaned = part
      .trim()
      .replace(/[^a-zA-Z0-9_$]/g, "")
      .replace(/^\$+/, "");
    if (!cleaned || cleaned.length < 2) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);

    const isPrivate = cleaned.startsWith("_");
    const stripped = isPrivate ? cleaned.replace(/^_+/, "") : cleaned;
    const isConstant = /^[A-Z0-9_]+$/.test(stripped) && stripped.length >= 2;
    const isTypeOrClass = !isConstant && /^[A-Z]/.test(stripped);

    all.push({ name: cleaned, isPrivate, isConstant, isTypeOrClass });
  }

  // Sort public symbols before private `_` helpers; within each group keep
  // classes/types first, then functions, then constants.
  const rank = (s: ParsedSymbol) =>
    (s.isPrivate ? 10 : 0) + (s.isTypeOrClass ? 0 : s.isConstant ? 2 : 1);

  all.sort((a, b) => rank(a) - rank(b));

  const selected = all.slice(0, MAX_SYMBOLS_PER_MODULE);
  return {
    selected,
    publicCount: selected.filter((s) => !s.isPrivate).length,
    privateCount: selected.filter((s) => s.isPrivate).length,
  };
}

function formatMember(sym: ParsedSymbol): string {
  const vis = sym.isPrivate ? "-" : "+";
  if (sym.isConstant || sym.isTypeOrClass) {
    return `${vis}${sym.name}`;
  }
  return `${vis}${sym.name}()`;
}

function makeUniqueClassId(filePath: string, used: Set<string>): string {
  const base = fileBaseName(filePath).replace(/\.[^.]+$/, "");
  let id = sanitizeMermaidId(base);
  if (!used.has(id)) {
    used.add(id);
    return id;
  }
  const parts = filePath.replace(/\\/g, "/").split("/");
  const parent = parts.length >= 2 ? parts[parts.length - 2] : "mod";
  id = sanitizeMermaidId(`${parent}_${base}`);
  let counter = 2;
  let candidate = id;
  while (used.has(candidate)) {
    candidate = `${id}_${counter++}`;
  }
  used.add(candidate);
  return candidate;
}

interface Candidate {
  path: string;
  runtime: RuntimeIslandId;
  layer: ArchLayerId;
  symbols: ParsedSymbol[];
  publicCount: number;
  privateCount: number;
  inDeg: number;
  outDeg: number;
  score: number;
}

/**
 * Select top modules using balanced quotas across runtime islands and layers
 * so no single dense cluster crowds out sibling pipeline stages.
 */
function selectWithQuotas(candidates: Candidate[], maxModules: number): Candidate[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  if (sorted.length <= maxModules) return sorted;

  const picked = new Set<string>();
  const result: Candidate[] = [];

  // Pass 1: pick the highest-ranked module from each (runtime, layer) bucket
  const buckets = new Map<string, Candidate[]>();
  for (const c of sorted) {
    const key = `${c.runtime}:${c.layer}`;
    const list = buckets.get(key) ?? [];
    list.push(c);
    buckets.set(key, list);
  }

  const bucketCounts = new Map<string, number>();

  for (const list of buckets.values()) {
    if (result.length >= maxModules) break;
    const top = list[0];
    if (top && !picked.has(top.path)) {
      picked.add(top.path);
      result.push(top);
      const key = `${top.runtime}:${top.layer}`;
      bucketCounts.set(key, (bucketCounts.get(key) ?? 0) + 1);
    }
  }

  // Pass 2: soft cap of 3 modules per (runtime, layer) bucket for role diversity
  const MAX_PER_BUCKET = 3;
  for (const c of sorted) {
    if (result.length >= maxModules) break;
    if (picked.has(c.path)) continue;
    const key = `${c.runtime}:${c.layer}`;
    if ((bucketCounts.get(key) ?? 0) >= MAX_PER_BUCKET) continue;
    picked.add(c.path);
    result.push(c);
    bucketCounts.set(key, (bucketCounts.get(key) ?? 0) + 1);
  }

  // Pass 3: fill any remaining slots by global architectural score
  for (const c of sorted) {
    if (result.length >= maxModules) break;
    if (picked.has(c.path)) continue;
    picked.add(c.path);
    result.push(c);
  }

  return result;
}

export function buildLLD(
  data: RepoData,
  options: { maxModules?: number } = {},
): LLDResult {
  const maxModules = options.maxModules ?? DEFAULT_MAX_MODULES;
  const graph: Record<string, string[]> = {};
  for (const [rawSrc, rawDeps] of Object.entries(data.dependencyGraph ?? {})) {
    const src = normalizeRepoPath(rawSrc);
    const deps = rawDeps.map(normalizeRepoPath);
    graph[src] = graph[src] ? Array.from(new Set([...graph[src], ...deps])) : deps;
  }
  const symbolIndex: Record<string, string> = {};
  for (const [k, v] of Object.entries(data.symbolIndex ?? {})) {
    symbolIndex[normalizeRepoPath(k)] = v;
  }
  const pageRank: Record<string, number> = {};
  for (const [k, v] of Object.entries(data.pageRankScores ?? {})) {
    pageRank[normalizeRepoPath(k)] = v;
  }
  const fanIn = computeFanInMap(graph);
  const entryPointSet = new Set(
    [...(data.entryPoints ?? []), ...(data.allEntryPoints ?? [])]
      .map(normalizeRepoPath)
      .filter((f) => !isNonCodeOrTestFile(f) && !isTrivialModuleFile(f)),
  );

  const roleMap = new Map<string, string>();
  for (const mod of data.analysis?.key_modules ?? []) {
    if (mod?.file && mod?.role) {
      roleMap.set(normalizeRepoPath(mod.file), mod.role);
    }
  }

  // Stage 1: Gather & filter source files
  const allFilesSet = new Set<string>([
    ...Object.keys(graph),
    ...Object.keys(symbolIndex),
  ]);
  for (const deps of Object.values(graph)) {
    for (const d of deps) allFilesSet.add(d);
  }

  const contentLenMap = new Map<string, number>();
  for (const fc of data.fileContents ?? []) {
    if (fc?.path && typeof fc.content === "string") {
      contentLenMap.set(normalizeRepoPath(fc.path), fc.content.trim().length);
    }
  }

  let excludedNonCodeCount = 0;
  let foldedTrivialCount = 0;
  const candidatePaths: string[] = [];

  for (const file of allFilesSet) {
    if (isNonCodeOrTestFile(file)) {
      excludedNonCodeCount++;
      continue;
    }
    const symCount = symbolIndex[file]
      ? symbolIndex[file]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean).length
      : 0;
    if (
      isTrivialModuleFile(file, {
        symbolCount: symCount,
        outDegree: graph[file]?.length ?? 0,
        inDegree: fanIn[file] ?? 0,
        contentLength: contentLenMap.get(file),
      })
    ) {
      foldedTrivialCount++;
      continue;
    }
    candidatePaths.push(file);
  }

  if (candidatePaths.length === 0) {
    return {
      mermaid: "classDiagram\n  class NoModulesFound",
      modules: [],
      edgeCount: 0,
      symbolCount: 0,
      manifest: {
        shownCount: 0,
        totalCandidateCount: 0,
        omittedCount: 0,
        foldedTrivialCount,
        excludedNonCodeCount,
        omittedByLayer: {},
      },
      isEmpty: true,
    };
  }

  // Stage 2: Runtime + layer + score calculation
  const runtimeCtx = buildRuntimeContext(candidatePaths);
  const candidates: Candidate[] = candidatePaths.map((path) => {
    const runtime = detectRuntime(path, runtimeCtx);
    const layer = classifyLayer(path, entryPointSet, runtime);
    const parsed = parseSymbols(symbolIndex[path]);
    const inDeg = fanIn[path] ?? 0;
    const outDeg = graph[path]?.length ?? 0;
    const pr = pageRank[path] ?? 0;
    const isKey = roleMap.has(path) ? 4 : 0;
    const isEntry = entryPointSet.has(path) ? 2 : 0;
    const symbolBonus = parsed.publicCount * 0.9 + parsed.privateCount * 0.2;
    const score = pr * 100 + inDeg * 2 + symbolBonus + isKey + isEntry;

    return {
      path,
      runtime,
      layer,
      symbols: parsed.selected,
      publicCount: parsed.publicCount,
      privateCount: parsed.privateCount,
      inDeg,
      outDeg,
      score,
    };
  });

  // Stage 3: Quota-based selection + truncation manifest
  const selectedCandidates = selectWithQuotas(candidates, maxModules);
  const selectedSet = new Set(selectedCandidates.map((c) => c.path));

  const omittedByLayer: Record<string, number> = {};
  for (const c of candidates) {
    if (selectedSet.has(c.path)) continue;
    omittedByLayer[c.layer] = (omittedByLayer[c.layer] ?? 0) + 1;
  }

  const usedIds = new Set<string>();
  const pathToId = new Map<string, string>();
  const runtimeGroups = new Map<RuntimeIslandId, LLDModuleSummary[]>();

  const modules: LLDModuleSummary[] = selectedCandidates.map((item) => {
    const classId = makeUniqueClassId(item.path, usedIds);
    pathToId.set(item.path, classId);
    const stereotype = classifyStereotype(
      item.path,
      item.runtime,
      item.layer,
      item.symbols.map((s) => s.name),
    );
    const summary: LLDModuleSummary = {
      path: item.path,
      name: fileBaseName(item.path),
      classId,
      runtime: item.runtime,
      runtimeLabel: RUNTIME_ISLANDS[item.runtime].label,
      layer: item.layer,
      stereotype,
      symbols: item.symbols.map((s) => s.name),
      publicSymbolCount: item.publicCount,
      privateSymbolCount: item.privateCount,
      fanIn: item.inDeg,
      fanOut: item.outDeg,
      role: roleMap.get(item.path),
    };
    const group = runtimeGroups.get(item.runtime) ?? [];
    group.push(summary);
    runtimeGroups.set(item.runtime, group);
    return summary;
  });

  // Stage 4: Emit Mermaid classDiagram grouped by runtime namespace
  const lines: string[] = ["classDiagram"];
  let totalSymbols = 0;

  const sortedRuntimes = Array.from(runtimeGroups.entries()).sort(
    ([a], [b]) => RUNTIME_ISLANDS[a].order - RUNTIME_ISLANDS[b].order,
  );

  for (const [runtimeId, group] of sortedRuntimes) {
    const useNamespace = sortedRuntimes.length > 1;
    if (useNamespace) {
      lines.push(`  namespace ${RUNTIME_ISLANDS[runtimeId].namespaceName} {`);
    }
    const indent = useNamespace ? "    " : "  ";

    for (const mod of group) {
      const candidate = selectedCandidates.find((c) => c.path === mod.path);
      lines.push(`${indent}class ${mod.classId} {`);
      lines.push(`${indent}  <<${mod.stereotype}>>`);
      if (candidate && candidate.symbols.length > 0) {
        for (const sym of candidate.symbols) {
          lines.push(`${indent}  ${formatMember(sym)}`);
          totalSymbols++;
        }
      }
      lines.push(`${indent}}`);
    }

    if (useNamespace) {
      lines.push(`  }`);
    }
  }

  // Stage 5: Emit dashed UML dependency arrows (`..>`) for imports
  const seenEdges = new Set<string>();
  let edgeCount = 0;

  for (const mod of modules) {
    const deps = graph[mod.path] ?? [];
    for (const dep of deps) {
      const targetId = pathToId.get(dep);
      if (!targetId || targetId === mod.classId) continue;
      const edgeKey = `${mod.classId}->${targetId}`;
      if (seenEdges.has(edgeKey)) continue;
      seenEdges.add(edgeKey);
      lines.push(`  ${mod.classId} ..> ${targetId}`);
      edgeCount++;
    }
  }

  return {
    mermaid: lines.join("\n"),
    modules,
    edgeCount,
    symbolCount: totalSymbols,
    manifest: {
      shownCount: modules.length,
      totalCandidateCount: candidates.length,
      omittedCount: Math.max(0, candidates.length - modules.length),
      foldedTrivialCount,
      excludedNonCodeCount,
      omittedByLayer,
    },
    isEmpty: false,
  };
}
