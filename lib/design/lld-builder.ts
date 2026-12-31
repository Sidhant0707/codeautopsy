// lib/design/lld-builder.ts
// Deterministic Low-Level Design (LLD) Mermaid classDiagram builder.
// Uses dependencyGraph, symbolIndex, pageRankScores, and key_modules already
// produced by the analysis pipeline — zero LLM calls required.

import type { RepoData } from "@/lib/types/analyze";
import {
  ARCH_LAYERS,
  classifyLayer,
  computeFanInMap,
  fileBaseName,
  isTestOrDocFile,
  sanitizeMermaidId,
} from "./layers";

export interface LLDModuleSummary {
  path: string;
  name: string;
  classId: string;
  layer: string;
  symbols: string[];
  fanIn: number;
  fanOut: number;
  role?: string;
}

export interface LLDResult {
  mermaid: string;
  modules: LLDModuleSummary[];
  edgeCount: number;
  symbolCount: number;
  isEmpty: boolean;
}

const DEFAULT_MAX_MODULES = 10;
const MAX_SYMBOLS_PER_MODULE = 6;

function parseSymbols(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const part of raw.split(",")) {
    const cleaned = part
      .trim()
      .replace(/[^a-zA-Z0-9_$]/g, "")
      .replace(/^\$+/, "");
    if (!cleaned || cleaned.length < 2) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= MAX_SYMBOLS_PER_MODULE) break;
  }
  return out;
}

function formatMember(symbol: string): string {
  // Constants in ALL_CAPS stay fields; PascalCase stays class/type;
  // camelCase/snake_case functions display with ().
  if (/^[A-Z0-9_]+$/.test(symbol)) {
    return `+${symbol}`;
  }
  if (/^[A-Z]/.test(symbol)) {
    return `+${symbol}`;
  }
  return `+${symbol}()`;
}

function makeUniqueClassId(filePath: string, used: Set<string>): string {
  const base = fileBaseName(filePath).replace(/\.[^.]+$/, "");
  let id = sanitizeMermaidId(base);
  if (!used.has(id)) {
    used.add(id);
    return id;
  }
  // Disambiguate colliding basenames using parent directory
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

export function buildLLD(
  data: RepoData,
  options: { maxModules?: number } = {},
): LLDResult {
  const maxModules = options.maxModules ?? DEFAULT_MAX_MODULES;
  const graph = data.dependencyGraph ?? {};
  const symbolIndex = data.symbolIndex ?? {};
  const pageRank = data.pageRankScores ?? {};
  const fanIn = computeFanInMap(graph);
  const entryPointSet = new Set([
    ...(data.entryPoints ?? []),
    ...(data.allEntryPoints ?? []),
  ]);

  const roleMap = new Map<string, string>();
  for (const mod of data.analysis?.key_modules ?? []) {
    if (mod?.file && mod?.role) {
      roleMap.set(mod.file, mod.role);
    }
  }

  // Gather candidate source files from graph + symbolIndex
  const allFilesSet = new Set<string>([
    ...Object.keys(graph),
    ...Object.keys(symbolIndex),
  ]);
  for (const deps of Object.values(graph)) {
    for (const d of deps) allFilesSet.add(d);
  }

  let candidates = Array.from(allFilesSet).filter((f) => !isTestOrDocFile(f));
  if (candidates.length === 0) {
    candidates = Array.from(allFilesSet);
  }

  if (candidates.length === 0) {
    return {
      mermaid: "classDiagram\n  class NoModulesFound",
      modules: [],
      edgeCount: 0,
      symbolCount: 0,
      isEmpty: true,
    };
  }

  // Score modules so the LLD focuses on the most architecturally significant ones
  const scored = candidates
    .map((path) => {
      const symbols = parseSymbols(symbolIndex[path]);
      const inDeg = fanIn[path] ?? 0;
      const outDeg = graph[path]?.length ?? 0;
      const pr = pageRank[path] ?? 0;
      const isKey = roleMap.has(path) ? 4 : 0;
      const isEntry = entryPointSet.has(path) ? 2 : 0;
      const score = pr * 100 + inDeg * 2 + symbols.length * 0.6 + isKey + isEntry;
      return { path, symbols, inDeg, outDeg, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, maxModules);

  const usedIds = new Set<string>();
  const pathToId = new Map<string, string>();

  const modules: LLDModuleSummary[] = scored.map((item) => {
    const classId = makeUniqueClassId(item.path, usedIds);
    pathToId.set(item.path, classId);
    const layerId = classifyLayer(item.path, entryPointSet);
    return {
      path: item.path,
      name: fileBaseName(item.path),
      classId,
      layer: ARCH_LAYERS[layerId].shortLabel,
      symbols: item.symbols,
      fanIn: item.inDeg,
      fanOut: item.outDeg,
      role: roleMap.get(item.path),
    };
  });

  const lines: string[] = ["classDiagram"];
  let totalSymbols = 0;

  for (const mod of modules) {
    lines.push(`  class ${mod.classId} {`);
    lines.push(`    <<${mod.layer}>>`);
    if (mod.symbols.length > 0) {
      for (const sym of mod.symbols) {
        lines.push(`    ${formatMember(sym)}`);
        totalSymbols++;
      }
    } else {
      // Fallback when symbolIndex isn't available (e.g. older cached analysis)
      lines.push(`    +int imports = ${mod.fanOut}`);
      lines.push(`    +int dependents = ${mod.fanIn}`);
    }
    lines.push(`  }`);
  }

  // Add direct import relationships between selected modules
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
      lines.push(`  ${mod.classId} --> ${targetId} : imports`);
      edgeCount++;
    }
  }

  return {
    mermaid: lines.join("\n"),
    modules,
    edgeCount,
    symbolCount: totalSymbols,
    isEmpty: false,
  };
}
