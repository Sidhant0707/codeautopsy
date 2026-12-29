"use client";

import { useMemo, useState } from "react";

type NodeStatus = "articulation" | "cycle" | "stable";

type SpecimenNode = {
  id: string;
  file: string;
  x: number;
  y: number;
  role: string;
  fanIn: number;
  fanOut: number;
  status: NodeStatus;
  note: string;
};

type SpecimenEdge = { from: string; to: string; cycle?: boolean };

const NODES: SpecimenNode[] = [
  {
    id: "page",
    file: "app/page.tsx",
    x: 104,
    y: 46,
    role: "Entry point",
    fanIn: 0,
    fanOut: 3,
    status: "stable",
    note: "The route visitors land on. It starts the whole read.",
  },
  {
    id: "analyze",
    file: "app/api/analyze/route.ts",
    x: 322,
    y: 46,
    role: "API route",
    fanIn: 4,
    fanOut: 4,
    status: "articulation",
    note: "Every web analysis passes through here. Break it and the product goes dark.",
  },
  {
    id: "fetcher",
    file: "lib/fetcher.ts",
    x: 466,
    y: 130,
    role: "Repo downloader",
    fanIn: 3,
    fanOut: 2,
    status: "cycle",
    note: "Pulls the repo as one tarball at the latest commit, with a per-file fallback.",
  },
  {
    id: "graph",
    file: "lib/dependency-graph.ts",
    x: 282,
    y: 168,
    role: "Graph engine",
    fanIn: 7,
    fanOut: 3,
    status: "articulation",
    note: "The aorta of the analysis. Remove it and 6 modules lose their import path.",
  },
  {
    id: "tarjan",
    file: "lib/graph/tarjan.ts",
    x: 104,
    y: 160,
    role: "Cycle + cut finder",
    fanIn: 1,
    fanOut: 0,
    status: "stable",
    note: "Finds articulation points and strongly connected components.",
  },
  {
    id: "filter",
    file: "lib/file-filter.ts",
    x: 464,
    y: 232,
    role: "Noise filter",
    fanIn: 2,
    fanOut: 1,
    status: "cycle",
    note: "Drops lock files, builds and binaries before anything is parsed.",
  },
  {
    id: "pr",
    file: "app/api/pr-impact/route.ts",
    x: 110,
    y: 344,
    role: "API route",
    fanIn: 1,
    fanOut: 1,
    status: "stable",
    note: "Walks imports upward from a pull request diff to find the blast radius.",
  },
  {
    id: "ai",
    file: "lib/ai/guide.ts",
    x: 310,
    y: 300,
    role: "Guide writer",
    fanIn: 2,
    fanOut: 1,
    status: "cycle",
    note: "Turns graph findings into the plain-English guide. Never invents topology.",
  },
  {
    id: "risk",
    file: "components/RiskRadar.tsx",
    x: 456,
    y: 340,
    role: "UI panel",
    fanIn: 1,
    fanOut: 1,
    status: "stable",
    note: "Renders the risk list: cycles, orphans, bridge edges and cut points.",
  },
];

const EDGES: SpecimenEdge[] = [
  { from: "page", to: "analyze" },
  { from: "analyze", to: "fetcher" },
  { from: "analyze", to: "graph" },
  { from: "fetcher", to: "filter" },
  { from: "filter", to: "fetcher", cycle: true },
  { from: "graph", to: "tarjan" },
  { from: "graph", to: "filter" },
  { from: "graph", to: "ai", cycle: true },
  { from: "ai", to: "graph", cycle: true },
  { from: "risk", to: "graph" },
  { from: "pr", to: "graph" },
];

const NODE_BY_ID = Object.fromEntries(NODES.map((n) => [n.id, n]));

function labelWidth(file: string) {
  return Math.max(104, file.length * 6.5 + 32);
}

function edgePath(a: SpecimenNode, b: SpecimenNode, cycle: boolean) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const bend = cycle ? 16 : len * 0.08;
  const nx = -dy / len;
  const ny = dx / len;
  const cx = (a.x + b.x) / 2 + nx * bend;
  const cy = (a.y + b.y) / 2 + ny * bend;
  return `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`;
}

const STATUS_META: Record<
  NodeStatus,
  { label: string; chip: string; stat: string; risk: string; riskClass: string }
> = {
  articulation: {
    label: "Articulation point",
    chip: "bg-signal-soft text-signal",
    stat: "Splits graph",
    risk: "High",
    riskClass: "text-signal",
  },
  cycle: {
    label: "In a cycle",
    chip: "bg-signal-soft text-signal",
    stat: "Imports loop",
    risk: "Medium",
    riskClass: "text-ink",
  },
  stable: {
    label: "Stable",
    chip: "bg-scrub-soft text-scrub",
    stat: "Holds",
    risk: "Low",
    riskClass: "text-scrub",
  },
};

export default function SpecimenPlate() {
  const [selectedId, setSelectedId] = useState("graph");
  const selected = NODE_BY_ID[selectedId];
  const selectedMeta = STATUS_META[selected.status];

  const neighbors = useMemo(() => {
    const set = new Set<string>();
    for (const edge of EDGES) {
      if (edge.from === selectedId) set.add(edge.to);
      if (edge.to === selectedId) set.add(edge.from);
    }
    return set;
  }, [selectedId]);

  const isActive = (edge: SpecimenEdge) =>
    edge.from === selectedId || edge.to === selectedId;

  return (
    <figure className="relative">
      <div className="overflow-hidden rounded-[6px] border border-ink bg-card shadow-[8px_8px_0_0_var(--color-rule)]">
        <div className="flex items-center justify-between gap-3 border-b border-rule px-4 py-3 font-atlas-mono text-[11px] uppercase tracking-[0.16em] sm:px-5">
          <span className="font-semibold text-ink">Specimen plate 01</span>
          <span className="truncate text-soft">
            Sidhant0707/codeautopsy — sample
          </span>
        </div>

        <div className="atlas-grid relative">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 h-16 animate-[atlas-scan_7s_linear_infinite] bg-[linear-gradient(to_bottom,transparent,rgba(197,54,26,0.12),transparent)]"
          />
          <svg
            viewBox="0 0 560 392"
            role="group"
            aria-label="Sample dependency graph. Select a file to inspect its role."
            className="relative block h-auto w-full select-none"
          >
            {EDGES.map((edge, i) => {
              const a = NODE_BY_ID[edge.from];
              const b = NODE_BY_ID[edge.to];
              const active = isActive(edge);
              return (
                <path
                  key={`base-${i}`}
                  d={edgePath(a, b, Boolean(edge.cycle))}
                  fill="none"
                  strokeWidth={active ? 1.8 : 1.2}
                  strokeDasharray={edge.cycle ? "5 5" : undefined}
                  className={[
                    edge.cycle
                      ? active
                        ? "stroke-signal animate-[atlas-dash_1.1s_linear_infinite]"
                        : "stroke-signal/45 animate-[atlas-dash_1.1s_linear_infinite]"
                      : active
                        ? "stroke-ink"
                        : "stroke-rule",
                  ].join(" ")}
                />
              );
            })}

            {NODES.map((node) => {
              const w = labelWidth(node.file);
              const isSelected = node.id === selectedId;
              const isNeighbor = neighbors.has(node.id);
              return (
                <g
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  aria-label={`${node.file} — ${node.role}`}
                  onClick={() => setSelectedId(node.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedId(node.id);
                    }
                  }}
                  className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-ink [&:focus-visible>rect]:stroke-[2.5]"
                >
                  <rect
                    x={node.x - w / 2}
                    y={node.y - 14}
                    width={w}
                    height={28}
                    rx={3}
                    strokeWidth={isSelected ? 1.5 : 1}
                    className={[
                      "transition-colors duration-150",
                      isSelected
                        ? "fill-ink stroke-ink"
                        : isNeighbor
                          ? "fill-card stroke-signal"
                          : "fill-card stroke-rule",
                    ].join(" ")}
                  />
                  <text
                    x={node.x}
                    y={node.y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={10.5}
                    className={`font-atlas-mono pointer-events-none ${
                      isSelected ? "fill-paper" : "fill-ink"
                    }`}
                  >
                    {node.file}
                  </text>
                  {node.status === "articulation" && (
                    <circle
                      cx={node.x + w / 2 - 2}
                      cy={node.y - 13}
                      r={4}
                      strokeWidth={2}
                      className="fill-signal stroke-card"
                    />
                  )}
                </g>
              );
            })}
          </svg>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-rule px-4 py-2.5 font-atlas-mono text-[10.5px] uppercase tracking-[0.12em] text-soft sm:px-5">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-px w-4 bg-ink" />
            imports
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="w-4 border-t border-dashed border-signal" />
            cycle
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-full bg-signal" />
            articulation point
          </span>
        </div>

        <div
          aria-live="polite"
          className="min-h-[178px] border-t border-rule bg-paper/60 px-4 py-4 sm:px-5 sm:py-5"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="font-atlas-mono text-[11px] uppercase tracking-[0.16em] text-soft">
              {selected.role}
            </span>
            <span
              className={`rounded-[3px] px-2 py-0.5 font-atlas-mono text-[10.5px] uppercase tracking-[0.12em] ${selectedMeta.chip}`}
            >
              {selectedMeta.label}
            </span>
          </div>
          <p className="mt-2 break-all font-atlas-mono text-sm font-semibold text-ink">
            {selected.file}
          </p>
          <p className="mt-2 text-sm leading-relaxed text-soft">
            {selected.note}
          </p>
          <dl className="mt-4 grid grid-cols-3 border-t border-rule pt-3">
            <div>
              <dt className="font-atlas-mono text-[10.5px] uppercase tracking-[0.14em] text-soft">
                Fan-in
              </dt>
              <dd className="mt-0.5 text-lg font-bold text-ink">
                {selected.fanIn}
              </dd>
            </div>
            <div>
              <dt className="font-atlas-mono text-[10.5px] uppercase tracking-[0.14em] text-soft">
                Fan-out
              </dt>
              <dd className="mt-0.5 text-lg font-bold text-ink">
                {selected.fanOut}
              </dd>
            </div>
            <div>
              <dt className="font-atlas-mono text-[10.5px] uppercase tracking-[0.14em] text-soft">
                Risk
              </dt>
              <dd className={`mt-0.5 text-lg font-bold ${selectedMeta.riskClass}`}>
                {selectedMeta.risk}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      <figcaption className="mt-4 flex items-start gap-2 font-atlas-mono text-[11px] leading-relaxed text-soft">
        <span aria-hidden className="text-signal">
          *
        </span>
        Sample plate. Select any file to preview its role — a real report scores
        every file in the repository.
      </figcaption>
    </figure>
  );
}
