// components/SystemDesignVisualizer.tsx
"use client";

import { useMemo, useState, useCallback } from "react";
import {
  Blocks,
  Network,
  Copy,
  Check,
  Code2,
  Eye,
  Layers,
  GitBranch,
  Braces,
} from "lucide-react";
import type { RepoData } from "@/lib/types/analyze";
import { buildHLD } from "@/lib/design/hld-builder";
import { buildLLD } from "@/lib/design/lld-builder";
import MermaidDiagram from "@/components/MermaidDiagram";
import InfoTooltip from "@/components/InfoTooltip";

interface DiagramCardProps {
  title: string;
  badge: string;
  subtitle: string;
  tooltip: string;
  icon: React.ReactNode;
  mermaid: string;
  minHeightClass: string;
  errorMessage: string;
  accentClass: string;
  footer?: React.ReactNode;
}

function DiagramCard({
  title,
  badge,
  subtitle,
  tooltip,
  icon,
  mermaid,
  minHeightClass,
  errorMessage,
  accentClass,
  footer,
}: DiagramCardProps) {
  const [copied, setCopied] = useState(false);
  const [showRaw, setShowRaw] = useState(false);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(mermaid);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable in some contexts
    }
  }, [mermaid]);

  return (
    <section className="rounded-2xl border border-white/10 bg-[#0e0e0e] overflow-hidden shadow-2xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-white/5 bg-white/[0.015]">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div
            className={`w-8 h-8 rounded-lg border flex items-center justify-center flex-shrink-0 ${accentClass}`}
          >
            {icon}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="text-xs font-mono font-bold uppercase tracking-widest text-white">
                {title}
              </h4>
              <span className="text-[9px] font-mono font-bold uppercase tracking-widest px-1.5 py-0.5 rounded border border-white/10 bg-white/5 text-slate-400">
                {badge}
              </span>
              <InfoTooltip content={tooltip} side="bottom" />
            </div>
            <p className="text-[11px] font-mono text-slate-500 mt-0.5 truncate">
              {subtitle}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-shrink-0">
          <button
            type="button"
            onClick={() => setShowRaw((v) => !v)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] text-[10px] font-mono uppercase tracking-wider text-slate-300 transition-colors"
          >
            {showRaw ? (
              <>
                <Eye className="w-3 h-3" />
                Diagram
              </>
            ) : (
              <>
                <Code2 className="w-3 h-3" />
                Mermaid
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] text-[10px] font-mono uppercase tracking-wider text-slate-300 transition-colors"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-emerald-400" />
                <span className="text-emerald-400">Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                Copy
              </>
            )}
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-4">
        {showRaw ? (
          <pre
            className={`w-full ${minHeightClass} max-h-[520px] overflow-auto custom-scrollbar rounded-xl bg-black/50 border border-white/5 p-4 text-[11px] font-mono text-emerald-300/90 leading-relaxed whitespace-pre`}
          >
            {mermaid}
          </pre>
        ) : (
          <MermaidDiagram
            chart={mermaid}
            minHeightClass={minHeightClass}
            errorMessage={errorMessage}
          />
        )}
      </div>

      {/* Optional Metadata Footer */}
      {footer && (
        <div className="px-4 sm:px-5 pb-4 pt-0">
          {footer}
        </div>
      )}
    </section>
  );
}

interface SystemDesignVisualizerProps {
  data: RepoData;
}

export default function SystemDesignVisualizer({
  data,
}: SystemDesignVisualizerProps) {
  const lld = useMemo(() => buildLLD(data), [data]);
  const hld = useMemo(() => buildHLD(data), [data]);

  if (lld.isEmpty && hld.isEmpty) {
    return (
      <div className="w-full h-full bg-[#0e0e0e] flex flex-col items-center justify-center p-6 text-center gap-2">
        <Network className="w-10 h-10 text-slate-600 mb-2" />
        <p className="text-slate-300 font-mono text-xs font-bold uppercase tracking-widest">
          No System Design Data
        </p>
        <p className="text-slate-500 font-mono text-[11px] max-w-sm">
          No dependency graph or symbol index was parsed for this repository.
        </p>
      </div>
    );
  }

  return (
    <div className="w-full h-full overflow-y-auto custom-scrollbar bg-[#070707] p-4 sm:p-5">
      <div className="max-w-7xl mx-auto space-y-4 pb-6">
        {/* Compact deterministic status strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[10px] font-mono px-2.5 py-1 rounded-lg border border-emerald-500/25 bg-emerald-500/10 text-emerald-400 uppercase tracking-widest font-bold">
              Deterministic · 0 AI Tokens
            </span>
            <span className="inline-flex items-center gap-1.5 text-[10px] font-mono px-2 py-1 rounded-lg border border-white/10 bg-white/[0.03] text-slate-400">
              <Layers className="w-3 h-3 text-slate-500" />
              {hld.layers.length} layers
            </span>
            <span className="inline-flex items-center gap-1.5 text-[10px] font-mono px-2 py-1 rounded-lg border border-white/10 bg-white/[0.03] text-slate-400">
              <Braces className="w-3 h-3 text-slate-500" />
              {lld.modules.length} core modules · {lld.symbolCount} symbols
            </span>
            <span className="inline-flex items-center gap-1.5 text-[10px] font-mono px-2 py-1 rounded-lg border border-white/10 bg-white/[0.03] text-slate-400">
              <GitBranch className="w-3 h-3 text-slate-500" />
              {hld.totalEdges} imports mapped
            </span>
          </div>
          <span className="text-[10px] font-mono text-slate-600 uppercase tracking-widest">
            {data.owner}/{data.repo}
          </span>
        </div>

        {/* 1. LLD (top card, matching wireframe) */}
        <DiagramCard
          title="Low-Level Design (LLD)"
          badge="Class Diagram"
          subtitle="Top core modules, extracted symbols, and direct import relationships"
          tooltip="Built deterministically from the dependency graph, PageRank scores, and extracted top-level symbols (zero LLM calls)."
          icon={<Blocks className="w-4 h-4 text-violet-400" />}
          accentClass="border-violet-500/25 bg-violet-500/10"
          mermaid={lld.mermaid}
          minHeightClass="min-h-[300px]"
          errorMessage="Could not render the generated LLD class diagram."
          footer={
            lld.modules.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {lld.modules.map((mod) => (
                  <span
                    key={mod.path}
                    title={mod.role ? `${mod.path} — ${mod.role}` : mod.path}
                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-white/8 bg-white/[0.02] text-[10px] font-mono text-slate-400"
                  >
                    <span className="text-violet-400/90 font-bold">
                      {mod.layer}
                    </span>
                    <span className="text-slate-300">{mod.name}</span>
                    {mod.symbols.length > 0 && (
                      <span className="text-slate-600">
                        ({mod.symbols.length})
                      </span>
                    )}
                  </span>
                ))}
              </div>
            ) : undefined
          }
        />

        {/* 2. HLD (bottom card, larger height matching wireframe) */}
        <DiagramCard
          title="High-Level Design (HLD)"
          badge="Architecture Flow"
          subtitle="Layered system overview, representative files, cross-layer edges & detected services"
          tooltip="Built deterministically by grouping files into architectural layers and collapsing cross-layer imports. External services come from detected tech stack metadata."
          icon={<Network className="w-4 h-4 text-sky-400" />}
          accentClass="border-sky-500/25 bg-sky-500/10"
          mermaid={hld.mermaid}
          minHeightClass="min-h-[420px]"
          errorMessage="Could not render the generated HLD architecture diagram."
          footer={
            hld.layers.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {hld.layers.map((layer) => (
                  <div
                    key={layer.id}
                    className="px-3 py-2 rounded-xl border border-white/8 bg-white/[0.02] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2 h-2 rounded-full flex-shrink-0"
                          style={{ backgroundColor: layer.color }}
                        />
                        <span className="text-[10px] font-mono font-bold text-slate-200 uppercase tracking-wider truncate">
                          {layer.label}
                        </span>
                      </div>
                      <p className="text-[9px] font-mono text-slate-500 truncate mt-0.5 pl-4">
                        {layer.topFiles
                          .map((f) => f.split("/").pop())
                          .join(" · ")}
                      </p>
                    </div>
                    <span className="text-[10px] font-mono font-bold text-slate-400 tabular-nums flex-shrink-0">
                      {layer.fileCount}
                    </span>
                  </div>
                ))}
              </div>
            ) : undefined
          }
        />
      </div>
    </div>
  );
}
