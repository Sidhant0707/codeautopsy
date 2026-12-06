"use client";
// components/live/Inspector.tsx
// What the current step is, its code (whole file, current line highlighted),
// and the values that went in and out of it.

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { AlertTriangle, ChevronRight, Database, ExternalLink, Globe, Maximize2, Minimize2, MousePointerClick, Server, SquareFunction } from "lucide-react";
import { codeFocus, filesTouched } from "@/lib/live/inspect";
import { displayName, interactionLabel, spanDuration, type PlayStep } from "@/lib/live/trace";
import type { LiveInteraction, LiveSpan, LiveSpanKind } from "@/lib/live/types";
import CodeView from "./CodeView";

const KIND_LABEL: Record<LiveSpanKind, string> = {
  fn: "function",
  method: "method",
  handler: "event handler",
  component: "render",
  hook: "hook",
  effect: "effect",
  callback: "callback",
  memo: "memo",
  route: "route handler",
  fetch: "request",
  request: "incoming request",
  db: "database query",
};

function pretty(v: unknown): string {
  if (v === undefined) return "undefined";
  if (typeof v === "string") return JSON.stringify(v);
  try {
    const s = JSON.stringify(v, null, 2);
    return s.length > 6000 ? `${s.slice(0, 6000)}\n…` : s;
  } catch {
    return String(v);
  }
}

function formatMs(ms: number | null): string {
  if (ms === null) return "running";
  if (ms < 1) return "<1 ms";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** Whether the inspector is tall enough to show the values open next to the code. */
function useRoomy(ref: RefObject<HTMLElement | null>, minHeight: number): boolean {
  const [roomy, setRoomy] = useState(() => typeof window !== "undefined" && window.innerHeight >= 900);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => setRoomy(entry.contentRect.height >= minHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, minHeight]);
  return roomy;
}

function Section({ title, open, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group border-b border-white/5 last:border-b-0">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 font-mono text-[10px] uppercase tracking-widest text-slate-400 hover:text-slate-200 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-3 w-3 transition-transform group-open:rotate-90" aria-hidden="true" />
        {title}
      </summary>
      <div className="px-3 pb-3">{children}</div>
    </details>
  );
}

function Json({ value }: { value: unknown }) {
  return <pre className="whitespace-pre-wrap break-words rounded-md bg-black/40 p-2.5 font-mono text-[11px] leading-relaxed text-slate-300">{pretty(value)}</pre>;
}

function SpanValues({ span, open }: { span: LiveSpan; open: boolean }) {
  if (span.kind === "db" && span.db) {
    return (
      <Section title={`Query · ${span.db.system}`} open={open}>
        <pre className="whitespace-pre-wrap break-words rounded-md bg-black/40 p-2.5 font-mono text-[11px] text-amber-100/90">{span.db.query}</pre>
      </Section>
    );
  }
  if ((span.kind === "fetch" || span.kind === "request") && span.http) {
    const h = span.http;
    return (
      <>
        <Section title="Request" open={open}>
          <div className="mb-2 break-all font-mono text-[11px] text-slate-300">
            <span className="text-sky-300">{h.method || "GET"}</span> {h.url || h.path}
            {h.status ? <span className={h.status >= 400 ? "text-red-300" : "text-emerald-300"}> → {h.status}</span> : null}
          </div>
          {h.linked !== undefined && (
            <p className="mb-2 text-[11px] text-slate-500">
              {h.linked ? "Matched to its server handler by trace ID." : "Matched to its server handler by method, path and time."}
            </p>
          )}
          {span.requestBody !== undefined && <Json value={span.requestBody} />}
        </Section>
        {span.responseBody !== undefined && (
          <Section title="Response" open={open}>
            <Json value={span.responseBody} />
          </Section>
        )}
      </>
    );
  }
  return (
    <>
      <Section title="Arguments" open={open}>
        {span.args && Object.keys(span.args).length ? <Json value={span.args} /> : <p className="text-[11px] text-slate-500">None</p>}
      </Section>
      <Section title="Returned" open={open}>
        {span.hasReturn ? <Json value={span.returned} /> : <p className="text-[11px] text-slate-500">{span.end === undefined ? "Still running" : "Nothing"}</p>}
      </Section>
      {span.settled && (
        <Section title={span.settled.ok ? "Promise resolved with" : "Promise"} open={open}>
          {span.settled.ok ? <Json value={span.settled.value} /> : <p className="text-[11px] text-red-300">Rejected</p>}
        </Section>
      )}
    </>
  );
}

interface Props {
  steps: PlayStep[];
  /** The step shown; -1 is the user's action itself. */
  index: number;
  interaction: LiveInteraction;
  repo: { owner: string; repo: string; sha?: string } | null;
  renders: string[];
  showRenders: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onPickFile: (file: string) => void;
  onUserScroll: () => void;
}

export default function Inspector({ steps, index, interaction, repo, renders, showRenders, expanded, onToggleExpand, onPickFile, onUserScroll }: Props) {
  const step = index >= 0 ? steps[index] : undefined;
  const span = step?.span;
  const focus = codeFocus(steps, index, interaction);
  const files = filesTouched(steps, interaction);
  const githubUrl = repo && focus ? `https://github.com/${repo.owner}/${repo.repo}/blob/${repo.sha || "HEAD"}/${focus.file}#L${focus.line}` : null;
  const Icon = !span ? MousePointerClick : span.kind === "db" ? Database : span.kind === "fetch" ? Globe : span.side === "server" ? Server : SquareFunction;
  const chip = "rounded bg-white/[0.06] px-1.5 py-0.5";
  const root = useRef<HTMLDivElement>(null);
  // Values open by default only when there's room for them and the code.
  const roomy = useRoomy(root, 520);

  return (
    <div ref={root} className="flex h-full min-h-0 flex-col bg-[#0d0d12]">
      <div className="flex flex-shrink-0 items-start gap-2.5 border-b border-white/10 px-3 py-2.5 [@media(max-height:540px)]:py-1.5">
        <Icon className={`mt-0.5 h-4 w-4 flex-shrink-0 ${!span ? "text-pink-300" : span.side === "server" ? "text-teal-300" : "text-violet-300"}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-mono text-[13px] text-white">
            {span ? displayName(span) : interactionLabel(interaction)}
            {focus && (
              <span className="hidden text-slate-500 [@media(max-height:540px)]:inline">
                {" "}
                · {focus.file.split("/").pop()}:{focus.line}
              </span>
            )}
          </h3>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-slate-400 [@media(max-height:540px)]:hidden">
            <span className={chip}>{span ? KIND_LABEL[span.kind] : "your action"}</span>
            {span && <span className={chip}>{span.side === "server" ? `server · ${span.service}` : "browser"}</span>}
            {span && <span>{formatMs(spanDuration(span))}</span>}
            {githubUrl && focus && (
              <a href={githubUrl} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1 text-slate-500 hover:text-white" title="Open on GitHub">
                <span className="truncate">
                  {focus.file.split("/").pop()}:{focus.line}
                </span>
                <ExternalLink className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
              </a>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onToggleExpand}
          className="flex-shrink-0 rounded-md p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          aria-label={expanded ? "Show the 3D view too" : "Give the code the whole space"}
          title={expanded ? "Show the 3D view too" : "Give the code the whole space"}
        >
          {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </button>
      </div>

      {span?.error && (
        <div className="mx-3 mt-2 flex flex-shrink-0 items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 p-2 text-xs text-red-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">
            {span.error.name}: {span.error.message}
          </span>
        </div>
      )}

      {files.length > 0 && (
        <div
          role="tablist"
          aria-label="Files"
          className="flex flex-shrink-0 gap-1 overflow-x-auto border-b border-white/10 px-2 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [@media(max-height:540px)]:hidden"
        >
          {files.map((f) => {
            const active = f === focus?.file;
            return (
              <button
                key={f}
                type="button"
                role="tab"
                aria-selected={active}
                title={f}
                onClick={() => onPickFile(f)}
                className={`flex-shrink-0 rounded-md px-2 py-1 font-mono text-[11px] transition-colors ${
                  active ? "bg-white/10 text-white" : "text-slate-500 hover:bg-white/5 hover:text-slate-200"
                }`}
              >
                {f.split("/").pop()}
              </button>
            );
          })}
        </div>
      )}

      <div className="min-h-[120px] flex-1 [@media(max-height:540px)]:min-h-[48px]">
        <CodeView file={focus?.file ?? null} line={focus?.line ?? null} onUserScroll={onUserScroll} />
      </div>

      <div className="max-h-[42%] flex-shrink-0 overflow-y-auto border-t border-white/10 [@media(max-height:540px)]:max-h-[34%]">
        {span ? (
          <SpanValues span={span} open={roomy} />
        ) : (
          <Section title="What happened" open={roomy}>
            <p className="text-xs leading-relaxed text-slate-300">
              {interaction.spanCount} calls{interaction.serverSpanCount ? `, ${interaction.serverSpanCount} of them on the server` : ""}. Press play or pick a step to follow them.
            </p>
            {interaction.errors.map((e, i) => (
              <p key={i} className="mt-2 flex items-start gap-1.5 text-xs text-red-300">
                <AlertTriangle className="mt-0.5 h-3 w-3 flex-shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{e}</span>
              </p>
            ))}
          </Section>
        )}
        {!showRenders && renders.length > 0 && (
          <p className="border-t border-white/5 px-3 py-2 font-mono text-[10px] leading-relaxed text-slate-500">
            Re-rendered afterwards: {renders.slice(0, 10).join(", ")}
            {renders.length > 10 ? "…" : ""}
          </p>
        )}
      </div>
    </div>
  );
}
