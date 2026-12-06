"use client";
// components/live/StepDetails.tsx
// Everything about the selected step: where the code is, the real arguments and
// return value, the HTTP request / database query, and the source around it.

import { useEffect, useState } from "react";
import { AlertTriangle, Database, ExternalLink, Globe, MousePointerClick, Server } from "lucide-react";
import { fetchSource } from "@/lib/live/store";
import { displayName, spanDuration, type PlayStep } from "@/lib/live/trace";
import type { LiveInteraction, LiveSpan } from "@/lib/live/types";

interface Props {
  step: PlayStep | null;
  interaction: LiveInteraction | null;
  repo: { owner: string; repo: string; sha?: string } | null;
}

const KIND_LABEL: Record<string, string> = {
  handler: "event handler",
  fn: "function",
  method: "method",
  hook: "React hook",
  component: "component render",
  memo: "useMemo",
  effect: "effect",
  callback: "callback",
  route: "route handler",
  request: "incoming request",
  fetch: "HTTP request",
  db: "database query",
};

function Value({ label, value }: { label: string; value: unknown }) {
  if (value === undefined) return null;
  const text = typeof value === "string" ? JSON.stringify(value) : JSON.stringify(value, null, 2);
  return (
    <div>
      <div className="mb-1 font-mono text-[10px] uppercase tracking-widest text-slate-500">{label}</div>
      <pre className="max-h-40 overflow-auto rounded-md bg-black/40 p-2 font-mono text-[11px] leading-relaxed text-slate-200 ring-1 ring-white/5">
        {text}
      </pre>
    </div>
  );
}

function Source({ file, line, repo }: { file: string; line?: number; repo: Props["repo"] }) {
  // Keyed by file so a previous file's text is never shown while the next one loads.
  const [loaded, setLoaded] = useState<{ file: string; text: string | null } | null>(null);
  useEffect(() => {
    let alive = true;
    fetchSource(file).then((t) => alive && setLoaded({ file, text: t }));
    return () => {
      alive = false;
    };
  }, [file]);
  const text = loaded?.file === file ? loaded.text : undefined;
  const github = repo?.sha ? `https://github.com/${repo.owner}/${repo.repo}/blob/${repo.sha}/${file}${line ? `#L${line}` : ""}` : null;
  const lines = text ? text.split("\n") : [];
  const target = line ?? 1;
  const from = Math.max(1, target - 4);
  const to = Math.min(lines.length, target + 14);
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="truncate font-mono text-[11px] text-slate-400">
          {file}
          {line ? `:${line}` : ""}
        </span>
        {github && (
          <a href={github} target="_blank" rel="noreferrer" className="flex flex-shrink-0 items-center gap-1 font-mono text-[10px] text-violet-300 hover:text-violet-200">
            GitHub <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>
      <div className="max-h-64 overflow-auto rounded-md bg-black/50 py-2 ring-1 ring-white/5">
        {text === undefined && <div className="px-3 font-mono text-[11px] text-slate-500">Loading source…</div>}
        {text === null && <div className="px-3 font-mono text-[11px] text-slate-500">Source isn&apos;t available for this file.</div>}
        {text &&
          lines.slice(from - 1, to).map((l, i) => {
            const n = from + i;
            return (
              <div key={n} className={`flex font-mono text-[11px] leading-5 ${n === target ? "bg-violet-500/20" : ""}`}>
                <span className="w-10 flex-shrink-0 select-none pr-3 text-right text-slate-600">{n}</span>
                <span className="whitespace-pre pr-3 text-slate-200">{l || " "}</span>
              </div>
            );
          })}
      </div>
    </div>
  );
}

function SpanHeader({ span }: { span: LiveSpan }) {
  const dur = spanDuration(span);
  const Icon = span.kind === "db" ? Database : span.side === "server" ? Server : Globe;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Icon className={`h-4 w-4 ${span.side === "server" ? "text-teal-300" : "text-violet-300"}`} aria-hidden="true" />
      <span className="font-mono text-sm font-semibold text-white">
        {displayName(span)}
      </span>
      <span className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">{KIND_LABEL[span.kind] || span.kind}</span>
      <span className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
        {span.side === "server" ? `server · ${span.service}` : "browser"}
      </span>
      {dur !== null && <span className="font-mono text-[10px] text-slate-500">{dur < 1 ? "<1" : Math.round(dur)} ms</span>}
    </div>
  );
}

export default function StepDetails({ step, interaction, repo }: Props) {
  if (!interaction) {
    return <div className="p-4 text-sm text-slate-500">Use the app on the left. Each click shows up here as a call tree.</div>;
  }
  if (!step) {
    const src = interaction.target.src;
    const [file, line] = src ? [src.replace(/:\d+$/, ""), Number(src.split(":").pop())] : [null, undefined];
    return (
      <div className="space-y-3 p-4">
        <div className="flex items-center gap-2 text-sm text-slate-200">
          <MousePointerClick className="h-4 w-4 text-pink-300" aria-hidden="true" />
          <span>
            {interaction.type === "load" ? "The page loaded" : `You used <${interaction.target.tag}>`}
            {interaction.target.text ? ` “${interaction.target.text}”` : ""}
          </span>
        </div>
        {file ? (
          <>
            <p className="text-xs text-slate-400">This element is rendered here. Press play to follow what happens next.</p>
            <Source file={file} line={line} repo={repo} />
          </>
        ) : (
          <p className="text-xs text-slate-400">Press play to follow the calls step by step.</p>
        )}
      </div>
    );
  }
  const span = step.span;
  return (
    <div className="space-y-3 p-4">
      <SpanHeader span={span} />
      {span.error && (
        <div className="flex items-start gap-2 rounded-md bg-red-500/10 p-2 text-xs text-red-200 ring-1 ring-red-500/30">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
          <span>
            {span.error.name}: {span.error.message}
          </span>
        </div>
      )}
      {span.http && (
        <div className="rounded-md bg-sky-500/5 p-2 font-mono text-[11px] text-sky-100 ring-1 ring-sky-400/20">
          {span.http.method} {span.http.url || span.http.path}
          {span.http.status != null && <span className={span.http.status >= 400 ? "text-red-300" : "text-emerald-300"}> → {span.http.status}</span>}
          {span.kind === "request" && (
            <div className="mt-1 text-[10px] text-slate-400">
              {span.http.linked ? "Linked to the browser request by its traceparent header." : "Matched to the browser request by method, path and time."}
            </div>
          )}
        </div>
      )}
      {span.db && (
        <pre className="overflow-auto rounded-md bg-amber-500/5 p-2 font-mono text-[11px] text-amber-100 ring-1 ring-amber-400/20">{span.db.query}</pre>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <Value label="Arguments" value={span.args && Object.keys(span.args).length ? span.args : undefined} />
        <Value label="Returned" value={span.hasReturn ? span.returned : undefined} />
        {span.settled && (span.settled.ok ? <Value label="Promise resolved with" value={span.settled.value} /> : <Value label="Promise" value="rejected" />)}
        <Value label="Request body" value={span.requestBody} />
        <Value label="Response body" value={span.responseBody} />
      </div>
      {span.file && <Source file={span.file} line={span.line} repo={repo} />}
    </div>
  );
}
