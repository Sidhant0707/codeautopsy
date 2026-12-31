// lib/design/hld-builder.ts
// Deterministic High-Level Design (HLD) Mermaid flowchart builder.
// Groups files into architectural layers, collapses import edges across layers,
// and attaches external services detected from tech_stack metadata.

import type { RepoData } from "@/lib/types/analyze";
import {
  ARCH_LAYERS,
  type ArchLayerId,
  classifyLayer,
  computeFanInMap,
  fileBaseName,
  isTestOrDocFile,
  sanitizeMermaidId,
  sanitizeMermaidLabel,
} from "./layers";

export interface DesignLayerSummary {
  id: ArchLayerId;
  label: string;
  fileCount: number;
  topFiles: string[];
  color: string;
}

export interface HLDLayerEdge {
  from: ArchLayerId;
  to: ArchLayerId;
  count: number;
}

export interface HLDResult {
  mermaid: string;
  layers: DesignLayerSummary[];
  layerEdges: HLDLayerEdge[];
  externalServices: string[];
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
  const graph = data.dependencyGraph ?? {};
  const entryPointSet = new Set([
    ...(data.entryPoints ?? []),
    ...(data.allEntryPoints ?? []),
  ]);
  const pageRank = data.pageRankScores ?? {};
  const fanIn = computeFanInMap(graph);

  // Collect all unique source files referenced in the graph
  const allNodesSet = new Set<string>();
  for (const [src, deps] of Object.entries(graph)) {
    allNodesSet.add(src);
    for (const dep of deps) allNodesSet.add(dep);
  }

  let candidateFiles = Array.from(allNodesSet).filter((f) => !isTestOrDocFile(f));
  if (candidateFiles.length === 0) {
    candidateFiles = Array.from(allNodesSet);
  }

  // Fallback to fileMetrics when dependency graph is empty
  if (candidateFiles.length === 0 && (data.fileMetrics?.length ?? 0) > 0) {
    const metricFiles = data.fileMetrics
      .map((m) => m.path)
      .filter((f) => !isTestOrDocFile(f));
    candidateFiles =
      metricFiles.length > 0
        ? metricFiles
        : data.fileMetrics.map((m) => m.path);
  }

  if (candidateFiles.length === 0) {
    return {
      mermaid: 'flowchart LR\n  empty["No architecture data available"]',
      layers: [],
      layerEdges: [],
      externalServices: [],
      totalFiles: 0,
      totalEdges: 0,
      isEmpty: true,
    };
  }

  // Group files into layers
  const fileLayer = new Map<string, ArchLayerId>();
  const layerFiles = new Map<ArchLayerId, string[]>();

  for (const file of candidateFiles) {
    const layer = classifyLayer(file, entryPointSet);
    fileLayer.set(file, layer);
    const list = layerFiles.get(layer) ?? [];
    list.push(file);
    layerFiles.set(layer, list);
  }

  // Rank files inside each layer by PageRank, then fanIn, then entry point status
  const rankScore = (f: string) =>
    (pageRank[f] ?? 0) * 100 +
    (fanIn[f] ?? 0) * 2 +
    (entryPointSet.has(f) ? 3 : 0);

  const layers: DesignLayerSummary[] = Array.from(layerFiles.entries())
    .sort(([a], [b]) => ARCH_LAYERS[a].order - ARCH_LAYERS[b].order)
    .map(([id, files]) => {
      const sorted = [...files].sort((a, b) => rankScore(b) - rankScore(a));
      return {
        id,
        label: ARCH_LAYERS[id].label,
        fileCount: files.length,
        topFiles: sorted.slice(0, MAX_FILES_PER_LAYER),
        color: ARCH_LAYERS[id].color,
      };
    });

  // Aggregate cross-layer edges
  const edgeCounts = new Map<string, number>();
  let totalEdges = 0;

  for (const [src, deps] of Object.entries(graph)) {
    const fromLayer = fileLayer.get(src);
    if (!fromLayer) continue;
    for (const dep of deps) {
      const toLayer = fileLayer.get(dep);
      if (!toLayer) continue;
      totalEdges++;
      if (fromLayer === toLayer) continue;
      const key = `${fromLayer}->${toLayer}`;
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
    }
  }

  const layerEdges: HLDLayerEdge[] = Array.from(edgeCounts.entries())
    .map(([key, count]) => {
      const [from, to] = key.split("->") as [ArchLayerId, ArchLayerId];
      return { from, to, count };
    })
    .sort((a, b) => b.count - a.count);

  const externalServices = detectExternalServices(data);

  // Build Mermaid flowchart LR
  const lines: string[] = ["flowchart LR"];

  // Declare layer subgraphs with hub node + top representative files
  for (const layer of layers) {
    const subId = `sg_${layer.id}`;
    const hubId = `layer_${layer.id}`;
    const title = sanitizeMermaidLabel(
      `${layer.label} (${layer.fileCount})`,
      44,
    );

    lines.push(`  subgraph ${subId}["${title}"]`);
    lines.push(`    direction TB`);

    const repLabels = layer.topFiles.map((f) =>
      sanitizeMermaidLabel(fileBaseName(f), 26),
    );
    const hubLabel =
      repLabels.length > 0
        ? `${sanitizeMermaidLabel(ARCH_LAYERS[layer.id].shortLabel.toUpperCase(), 16)} · ${layer.fileCount} files`
        : sanitizeMermaidLabel(layer.label, 30);

    lines.push(`    ${hubId}["${hubLabel}"]`);

    layer.topFiles.forEach((file, idx) => {
      const fId = `f_${layer.id}_${idx}`;
      const fLabel = sanitizeMermaidLabel(fileBaseName(file), 28);
      lines.push(`    ${fId}(["${fLabel}"])`);
      lines.push(`    ${hubId} --- ${fId}`);
    });

    lines.push(`  end`);
  }

  // Add cross-layer edges
  for (const edge of layerEdges) {
    const label = edge.count === 1 ? "1 import" : `${edge.count} imports`;
    lines.push(`  layer_${edge.from} -->|"${label}"| layer_${edge.to}`);
  }

  // Attach detected external services to backend/data/service layer
  if (externalServices.length > 0) {
    const anchorLayer =
      layers.find((l) => l.id === "data")?.id ??
      layers.find((l) => l.id === "service")?.id ??
      layers.find((l) => l.id === "api")?.id ??
      layers[layers.length - 1]?.id;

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
        lines.push(`  layer_${anchorLayer} -.-> ${sId}`);
      });
    }
  }

  // Subtle dark-mode class styling matching CodeAutopsy palette
  lines.push(
    `  classDef hub fill:#141414,stroke:#334155,stroke-width:1.5px,color:#f8fafc`,
  );
  lines.push(
    `  classDef fileNode fill:#0d0d0d,stroke:#1e293b,stroke-width:1px,color:#cbd5e1`,
  );
  lines.push(
    `  classDef extNode fill:#111827,stroke:#0ea5e9,stroke-width:1px,color:#bae6fd`,
  );

  for (const layer of layers) {
    lines.push(`  class layer_${layer.id} hub`);
    layer.topFiles.forEach((_, idx) => {
      lines.push(`  class f_${layer.id}_${idx} fileNode`);
    });
  }
  externalServices.forEach((svc, idx) => {
    const sId = `ext_${idx}_${sanitizeMermaidId(svc).slice(0, 12)}`;
    lines.push(`  class ${sId} extNode`);
  });

  return {
    mermaid: lines.join("\n"),
    layers,
    layerEdges,
    externalServices,
    totalFiles: candidateFiles.length,
    totalEdges,
    isEmpty: false,
  };
}
