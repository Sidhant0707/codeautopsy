// lib/design/hld-builder.ts
// Multi-stage deterministic High-Level Design (HLD) Mermaid flowchart builder:
//   1. Filter non-code / test / eval fixtures and fold trivial markers (__init__.py, version.py)
//   2. Partition files into explicit runtime islands (frontend, backend_python, backend_node, ...)
//   3. Group into pure single-stack layers inside each runtime island
//   4. Emit intra-runtime import edges + dashed client-server boundary edges + external services

import type { RepoData } from "@/lib/types/analyze";
import {
  ARCH_LAYERS,
  RUNTIME_ISLANDS,
  type ArchLayerId,
  type RuntimeIslandId,
  buildRuntimeContext,
  classifyLayer,
  computeFanInMap,
  detectRuntime as detectFileRuntime,
  formatClusterFileLabels,
  isNonCodeOrTestFile,
  isTrivialModuleFile,
  normalizeRepoPath,
  pluralize,
  sanitizeMermaidId,
  sanitizeMermaidLabel,
} from "./layers";

export interface DesignLayerSummary {
  id: ArchLayerId;
  runtime: RuntimeIslandId;
  runtimeLabel: string;
  key: string; // `${runtime}_${id}`
  label: string;
  fileCount: number;
  topFiles: string[];
  topFileLabels: string[];
  color: string;
}

export interface HLDLayerEdge {
  from: string; // `${runtime}_${layer}`
  to: string; // `${runtime}_${layer}`
  count: number;
  crossRuntime: boolean;
  label: string;
}

export interface HLDRuntimeSummary {
  id: RuntimeIslandId;
  label: string;
  fileCount: number;
  color: string;
  layers: DesignLayerSummary[];
}

export interface HLDResult {
  mermaid: string;
  runtimes: HLDRuntimeSummary[];
  layers: DesignLayerSummary[];
  layerEdges: HLDLayerEdge[];
  externalServices: string[];
  foldedTrivialCount: number;
  excludedNonCodeCount: number;
  totalFiles: number;
  totalEdges: number;
  isEmpty: boolean;
}

const MAX_FILES_PER_LAYER = 3;
const MAX_EXTERNAL_SERVICES = 5;

const EXTERNAL_PATTERNS = [
  /supabase/i,
  /postgres/i,
  /mysql/i,
  /mongo/i,
  /redis/i,
  /upstash/i,
  /groq/i,
  /openai/i,
  /gemini/i,
  /anthropic/i,
  /claude/i,
  /llm/i,
  /stripe/i,
  /razorpay/i,
  /lemonsqueezy/i,
  /firebase/i,
  /aws|s3|dynamodb/i,
  /github\s*api|octokit/i,
  /e2b|sandbox/i,
  /pinecone|chroma|qdrant|weaviate/i,
];

function detectExternalServices(data: RepoData): string[] {
  const stack = data.analysis?.tech_stack ?? [];
  const seen = new Set<string>();
  const matched: string[] = [];

  for (const item of stack) {
    const name = item?.name?.trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    const text = `${name} ${item.purpose ?? ""}`;
    if (EXTERNAL_PATTERNS.some((re) => re.test(text))) {
      seen.add(name.toLowerCase());
      matched.push(name);
      if (matched.length >= MAX_EXTERNAL_SERVICES) break;
    }
  }
  return matched;
}

export function buildHLD(data: RepoData): HLDResult {
  const graph: Record<string, string[]> = {};
  for (const [rawSrc, rawDeps] of Object.entries(data.dependencyGraph ?? {})) {
    const src = normalizeRepoPath(rawSrc);
    const deps = rawDeps.map(normalizeRepoPath);
    graph[src] = graph[src] ? Array.from(new Set([...graph[src], ...deps])) : deps;
  }
  const entryPointSet = new Set(
    [...(data.entryPoints ?? []), ...(data.allEntryPoints ?? [])]
      .map(normalizeRepoPath)
      .filter((f) => !isNonCodeOrTestFile(f) && !isTrivialModuleFile(f)),
  );
  const pageRank: Record<string, number> = {};
  for (const [k, v] of Object.entries(data.pageRankScores ?? {})) {
    pageRank[normalizeRepoPath(k)] = v;
  }
  const fanIn = computeFanInMap(graph);

  // Stage 1: Collect canonical nodes and apply deterministic filtering
  const allNodesSet = new Set<string>();
  for (const [src, deps] of Object.entries(graph)) {
    allNodesSet.add(src);
    for (const dep of deps) allNodesSet.add(dep);
  }
  if (allNodesSet.size === 0) {
    for (const m of data.fileMetrics ?? []) allNodesSet.add(normalizeRepoPath(m.path));
  }

  let excludedNonCodeCount = 0;
  let foldedTrivialCount = 0;
  const candidateFiles: string[] = [];

  for (const file of allNodesSet) {
    if (isNonCodeOrTestFile(file)) {
      excludedNonCodeCount++;
      continue;
    }
    if (isTrivialModuleFile(file)) {
      foldedTrivialCount++;
      continue;
    }
    candidateFiles.push(file);
  }

  if (candidateFiles.length === 0) {
    return {
      mermaid: 'flowchart LR\n  empty["No architecture data available"]',
      runtimes: [],
      layers: [],
      layerEdges: [],
      externalServices: [],
      foldedTrivialCount,
      excludedNonCodeCount,
      totalFiles: 0,
      totalEdges: 0,
      isEmpty: true,
    };
  }

  // Stage 2: Partition into explicit runtime islands (no cross-stack buckets)
  const runtimeCtx = buildRuntimeContext(candidateFiles);
  const fileRuntime = new Map<string, RuntimeIslandId>();
  const fileLayerKey = new Map<string, string>();
  const runtimeLayerFiles = new Map<
    RuntimeIslandId,
    Map<ArchLayerId, string[]>
  >();

  for (const file of candidateFiles) {
    const runtime = detectFileRuntime(file, runtimeCtx);
    const layer = classifyLayer(file, entryPointSet, runtime);
    const key = `${runtime}_${layer}`;

    fileRuntime.set(file, runtime);
    fileLayerKey.set(file, key);

    let layerMap = runtimeLayerFiles.get(runtime);
    if (!layerMap) {
      layerMap = new Map();
      runtimeLayerFiles.set(runtime, layerMap);
    }
    const list = layerMap.get(layer) ?? [];
    list.push(file);
    layerMap.set(layer, list);
  }

  // Rank files inside each layer by PageRank, then fanIn, then entry point status
  const rankScore = (f: string) =>
    (pageRank[f] ?? 0) * 100 +
    (fanIn[f] ?? 0) * 2 +
    (entryPointSet.has(f) ? 3 : 0);

  const runtimes: HLDRuntimeSummary[] = [];
  const layers: DesignLayerSummary[] = [];

  for (const [runtimeId, layerMap] of Array.from(
    runtimeLayerFiles.entries(),
  ).sort(([a], [b]) => RUNTIME_ISLANDS[a].order - RUNTIME_ISLANDS[b].order)) {
    const rMeta = RUNTIME_ISLANDS[runtimeId];
    const rLayers: DesignLayerSummary[] = Array.from(layerMap.entries())
      .sort(([a], [b]) => ARCH_LAYERS[a].order - ARCH_LAYERS[b].order)
      .map(([layerId, files]) => {
        const uniqueFiles = Array.from(new Set(files));
        const sorted = [...uniqueFiles].sort((a, b) => rankScore(b) - rankScore(a));
        const topFiles = sorted.slice(0, MAX_FILES_PER_LAYER);
        const topFileLabels = formatClusterFileLabels(topFiles);
        const summary: DesignLayerSummary = {
          id: layerId,
          runtime: runtimeId,
          runtimeLabel: rMeta.label,
          key: `${runtimeId}_${layerId}`,
          label: ARCH_LAYERS[layerId].label,
          fileCount: uniqueFiles.length,
          topFiles,
          topFileLabels,
          color: ARCH_LAYERS[layerId].color,
        };
        layers.push(summary);
        return summary;
      });

    runtimes.push({
      id: runtimeId,
      label: rMeta.label,
      fileCount: rLayers.reduce((sum, l) => sum + l.fileCount, 0),
      color: rMeta.color,
      layers: rLayers,
    });
  }

  // Stage 3: Aggregate directed edges between layer keys
  const edgeCounts = new Map<string, { count: number; crossRuntime: boolean }>();
  let totalEdges = 0;

  for (const [src, deps] of Object.entries(graph)) {
    const fromKey = fileLayerKey.get(src);
    const fromRuntime = fileRuntime.get(src);
    if (!fromKey || !fromRuntime) continue;

    for (const dep of deps) {
      const toKey = fileLayerKey.get(dep);
      const toRuntime = fileRuntime.get(dep);
      if (!toKey || !toRuntime) continue;
      totalEdges++;
      if (fromKey === toKey) continue;

      const edgeKey = `${fromKey}->${toKey}`;
      const existing = edgeCounts.get(edgeKey);
      const crossRuntime = fromRuntime !== toRuntime;
      if (existing) {
        existing.count++;
      } else {
        edgeCounts.set(edgeKey, { count: 1, crossRuntime });
      }
    }
  }

  const layerEdges: HLDLayerEdge[] = Array.from(edgeCounts.entries())
    .map(([edgeKey, meta]) => {
      const [from, to] = edgeKey.split("->");
      return {
        from,
        to,
        count: meta.count,
        crossRuntime: meta.crossRuntime,
        label: meta.crossRuntime
          ? `HTTP / ${pluralize(meta.count, "ref")}`
          : pluralize(meta.count, "import"),
      };
    })
    .sort((a, b) => b.count - a.count);

  // Add an explicit client-server boundary edge if frontend & backend both exist
  // and no direct static import edge crosses them yet.
  const hasFrontend = runtimes.find((r) => r.id === "frontend");
  const backendRuntime =
    runtimes.find((r) => r.id === "backend_python") ??
    runtimes.find((r) => r.id === "backend_node");

  if (hasFrontend && backendRuntime) {
    const hasCrossEdge = layerEdges.some(
      (e) =>
        e.from.startsWith("frontend_") &&
        e.to.startsWith(`${backendRuntime.id}_`),
    );
    if (!hasCrossEdge) {
      const fromLayer =
        hasFrontend.layers.find((l) => l.id === "client") ??
        hasFrontend.layers[0];
      const toLayer =
        backendRuntime.layers.find((l) => l.id === "api") ??
        backendRuntime.layers.find((l) => l.id === "entry") ??
        backendRuntime.layers[0];

      if (fromLayer && toLayer) {
        layerEdges.push({
          from: fromLayer.key,
          to: toLayer.key,
          count: 0,
          crossRuntime: true,
          label: "HTTP / API boundary",
        });
      }
    }
  }

  const externalServices = detectExternalServices(data);

  // Stage 4: Emit clean nested Mermaid flowchart LR
  const lines: string[] = ["flowchart LR"];

  for (const rt of runtimes) {
    const rtTitle = sanitizeMermaidLabel(
      `${rt.label} (${pluralize(rt.fileCount, "file")})`,
      48,
    );
    lines.push(`  subgraph rt_${rt.id}["${rtTitle}"]`);
    lines.push(`    direction LR`);

    for (const layer of rt.layers) {
      const nodeId = `L_${layer.key}`;
      const repFiles = layer.topFileLabels
        .map((lbl) => sanitizeMermaidLabel(lbl, 28))
        .join(", ");
      const label = sanitizeMermaidLabel(
        `${layer.label} · ${pluralize(layer.fileCount, "file")}${repFiles ? `\\n${repFiles}` : ""}`,
        110,
      ).replace(/\\n/g, "<br/>");
      lines.push(`    ${nodeId}["${label}"]`);
    }

    lines.push(`  end`);
  }

  // Emit intra-runtime import edges (solid) and cross-runtime boundary edges (dashed)
  for (const edge of layerEdges) {
    const fromId = `L_${edge.from}`;
    const toId = `L_${edge.to}`;
    const safeLabel = sanitizeMermaidLabel(edge.label, 28);
    if (edge.crossRuntime) {
      lines.push(`  ${fromId} -.->|"${safeLabel}"| ${toId}`);
    } else {
      lines.push(`  ${fromId} -->|"${safeLabel}"| ${toId}`);
    }
  }

  // Attach detected external services to the backend runtime (never frontend)
  if (externalServices.length > 0) {
    const anchorLayer =
      backendRuntime?.layers.find((l) => l.id === "data") ??
      backendRuntime?.layers.find((l) => l.id === "service") ??
      backendRuntime?.layers.find((l) => l.id === "api") ??
      layers.find((l) => l.id === "data") ??
      layers.find((l) => l.id === "service") ??
      layers[layers.length - 1];

    lines.push(`  subgraph sg_external["External Services"]`);
    lines.push(`    direction TB`);
    externalServices.forEach((svc, idx) => {
      const sId = `ext_${idx}_${sanitizeMermaidId(svc).slice(0, 12)}`;
      lines.push(`    ${sId}[("${sanitizeMermaidLabel(svc, 26)}")]`);
    });
    lines.push(`  end`);

    if (anchorLayer) {
      externalServices.forEach((svc, idx) => {
        const sId = `ext_${idx}_${sanitizeMermaidId(svc).slice(0, 12)}`;
        lines.push(`  L_${anchorLayer.key} -.-> ${sId}`);
      });
    }
  }

  // Dark-mode styling matching CodeAutopsy theme
  lines.push(
    `  classDef layerFe fill:#0c192c,stroke:#38bdf8,stroke-width:1.2px,color:#e0f2fe`,
  );
  lines.push(
    `  classDef layerPy fill:#091f1a,stroke:#34d399,stroke-width:1.2px,color:#d1fae5`,
  );
  lines.push(
    `  classDef layerNode fill:#19122b,stroke:#a78bfa,stroke-width:1.2px,color:#ede9fe`,
  );
  lines.push(
    `  classDef layerOther fill:#18181b,stroke:#64748b,stroke-width:1.2px,color:#e2e8f0`,
  );
  lines.push(
    `  classDef extNode fill:#111827,stroke:#0ea5e9,stroke-width:1px,color:#bae6fd`,
  );

  for (const layer of layers) {
    const cls =
      layer.runtime === "frontend"
        ? "layerFe"
        : layer.runtime === "backend_python"
          ? "layerPy"
          : layer.runtime === "backend_node"
            ? "layerNode"
            : "layerOther";
    lines.push(`  class L_${layer.key} ${cls}`);
  }
  externalServices.forEach((svc, idx) => {
    const sId = `ext_${idx}_${sanitizeMermaidId(svc).slice(0, 12)}`;
    lines.push(`  class ${sId} extNode`);
  });

  return {
    mermaid: lines.join("\n"),
    runtimes,
    layers,
    layerEdges,
    externalServices,
    foldedTrivialCount,
    excludedNonCodeCount,
    totalFiles: candidateFiles.length,
    totalEdges,
    isEmpty: false,
  };
}
