// lib/graph/display-subgraph.ts
//
// Whole-repo graphs can have thousands of files, which a force-directed map in
// the browser can't lay out smoothly. This picks the most connected files to
// draw; the analysis itself (dead code, risk, PR impact) still uses every file.

export const MAX_MAP_NODES = 150;

export interface DisplaySubgraph {
  graph: Record<string, string[]>;
  shown: number;
  total: number;
}

export function selectDisplaySubgraph(
  graph: Record<string, string[]>,
  options: { keep?: string[]; pageRank?: Record<string, number>; max?: number } = {},
): DisplaySubgraph {
  const max = options.max ?? MAX_MAP_NODES;
  const nodes = Object.keys(graph);
  if (nodes.length <= max) return { graph, shown: nodes.length, total: nodes.length };

  const fanIn = new Map<string, number>();
  for (const targets of Object.values(graph)) {
    for (const t of targets) fanIn.set(t, (fanIn.get(t) ?? 0) + 1);
  }

  const score = (n: string) =>
    (fanIn.get(n) ?? 0) * 2 + (graph[n]?.length ?? 0) + (options.pageRank?.[n] ?? 0) / 10;

  const chosen = new Set<string>();
  for (const n of options.keep ?? []) {
    if (graph[n] && chosen.size < max) chosen.add(n);
  }
  for (const n of [...nodes].sort((a, b) => score(b) - score(a))) {
    if (chosen.size >= max) break;
    chosen.add(n);
  }

  const sub: Record<string, string[]> = {};
  for (const n of chosen) sub[n] = (graph[n] ?? []).filter((t) => chosen.has(t));
  return { graph: sub, shown: chosen.size, total: nodes.length };
}
