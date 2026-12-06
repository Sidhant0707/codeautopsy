"use client";
// components/live/LivePanel.tsx
// "Live X-ray" tab: runs the analysed repository in a sandbox and replays every
// click through the code in 3D.

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Play, Radar, Sparkles, Square } from "lucide-react";
import type { RepoData } from "@/lib/types/analyze";
import { loadRecording, resetLive, startLive, stopLive, useLiveStore } from "@/lib/live/store";
import { isRecording } from "@/lib/live/store";
import type { LiveStage } from "@/lib/live/types";
import LiveWorkspace from "./LiveWorkspace";

interface LiveConfig {
  enabled: boolean;
  provider: string;
  message: string | null;
  runsPerDay: { free: number; pro: number };
  maxSessionMinutes: { free: number; pro: number };
}

const STAGES: Array<{ id: LiveStage; label: string }> = [
  { id: "booting", label: "Start sandbox" },
  { id: "downloading", label: "Download code" },
  { id: "detecting", label: "Detect framework" },
  { id: "installing", label: "Install dependencies" },
  { id: "instrumenting", label: "Add tracing" },
  { id: "starting", label: "Start the app" },
  { id: "ready", label: "Ready" },
];

async function loadDemo() {
  const res = await fetch("/live-demo/recording.json");
  const data = await res.json();
  if (isRecording(data)) loadRecording(data, "demo");
}

function DemoApp() {
  return (
    <div className="relative h-full w-full bg-[#f6f5f2]">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/live-demo/app.png" alt="The recorded todo app" className="h-full w-full object-cover object-top" />
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent p-3 text-xs text-white">
        Recorded session of a small Vite + Express todo app. Run your repo to use it live.
      </div>
    </div>
  );
}

export default function LivePanel({ data, isPro }: { data: RepoData; isPro: boolean }) {
  const state = useLiveStore();
  const [config, setConfig] = useState<LiveConfig | null>(null);
  const isUpload = data.analysisCoverage?.source === "upload" || !data.owner || !data.repo;
  const repoKey = `${data.owner}/${data.repo}`;
  const repo = state.session
    ? { owner: state.session.owner, repo: state.session.repo, sha: state.session.commitSha }
    : state.mode === "demo"
      ? null
      : { owner: data.owner, repo: data.repo, sha: data.commitSha };

  useEffect(() => {
    let alive = true;
    fetch("/api/live/start")
      .then((r) => r.json())
      .then((c) => alive && setConfig(c))
      .catch(() => alive && setConfig({ enabled: false, provider: "none", message: "Couldn't check Live X-ray availability.", runsPerDay: { free: 0, pro: 0 }, maxSessionMinutes: { free: 0, pro: 0 } }));
    return () => {
      alive = false;
    };
  }, []);

  const otherRepoRunning = state.mode === "running" && state.repoKey && state.repoKey !== repoKey;
  const ready = state.status?.stage === "ready";

  // ── Workspace (live, ended or demo) ──
  if (state.mode === "demo" || state.mode === "ended" || (state.mode === "running" && ready)) {
    const banner =
      state.mode === "demo" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-violet-400/20 bg-violet-500/10 px-3 py-2 text-xs text-violet-100">
          <span>
            <Sparkles className="mr-1.5 inline h-3.5 w-3.5" aria-hidden="true" />
            Replaying a recorded session{state.recording?.repo ? ` of ${state.recording.repo}` : ""}.
          </span>
          <button type="button" onClick={resetLive} className="rounded-md bg-white/10 px-2 py-1 font-mono text-[10px] uppercase tracking-wider hover:bg-white/20">
            Close
          </button>
        </div>
      ) : state.mode === "ended" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-slate-300">
          <span>The sandbox has stopped{state.error ? ` (${state.error})` : ""}. You can still replay everything you recorded.</span>
          <button type="button" onClick={resetLive} className="rounded-md bg-white/10 px-2 py-1 font-mono text-[10px] uppercase tracking-wider hover:bg-white/20">
            New session
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-400/20 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-100">
          <span>
            <span className="mr-1.5 inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-400" aria-hidden="true" />
            {state.repoKey} is running ({state.status?.frontend?.kind}
            {state.status?.notes?.length ? ` · ${state.status.notes[0]}` : ""}).
          </span>
          <button type="button" onClick={stopLive} className="flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 font-mono text-[10px] uppercase tracking-wider hover:bg-white/20">
            <Square className="h-3 w-3" /> Stop
          </button>
        </div>
      );
    return (
      <LiveWorkspace
        state={state}
        repo={repo}
        live={state.mode === "running" && ready}
        banner={banner}
        appPlaceholder={
          state.mode === "demo" ? (
            <DemoApp />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-center text-sm text-slate-500">The app is no longer running.</div>
          )
        }
      />
    );
  }

  // ── Building ──
  if (state.mode === "starting" || state.mode === "running") {
    const stage = state.status?.stage ?? "booting";
    const failed = stage === "failed";
    const idx = STAGES.findIndex((s) => s.id === stage);
    return (
      <div className="absolute inset-0 overflow-y-auto p-4 sm:p-8">
        <div className="mx-auto max-w-3xl space-y-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-white">{failed ? "The app couldn't start" : `Running ${state.repoKey}`}</h2>
              <p className="mt-1 text-sm text-slate-400">{state.mode === "starting" ? "Creating a sandbox…" : state.status?.message || "Connecting to the sandbox…"}</p>
            </div>
            <button type="button" onClick={failed ? resetLive : stopLive} className="flex flex-shrink-0 items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5">
              <Square className="h-3.5 w-3.5" /> {failed ? "Close" : "Stop"}
            </button>
          </div>
          <ol className="grid gap-2 sm:grid-cols-7">
            {STAGES.map((s, i) => {
              const done = idx > i || stage === "ready";
              const activeStage = idx === i && !failed;
              return (
                <li key={s.id} className={`rounded-lg border px-2 py-2 text-center ${done ? "border-emerald-400/30 bg-emerald-500/5" : activeStage ? "border-violet-400/40 bg-violet-500/10" : "border-white/10"}`}>
                  <div className="flex justify-center">
                    {done ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-300" aria-hidden="true" />
                    ) : activeStage ? (
                      <Loader2 className="h-4 w-4 animate-spin text-violet-300" aria-hidden="true" />
                    ) : failed && idx === i ? (
                      <AlertTriangle className="h-4 w-4 text-red-300" aria-hidden="true" />
                    ) : (
                      <span className="h-4 w-4 rounded-full border border-white/20" />
                    )}
                  </div>
                  <div className="mt-1 text-[10px] leading-tight text-slate-400">{s.label}</div>
                </li>
              );
            })}
          </ol>
          {failed && state.error && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-100">{state.error}</div>
          )}
          {state.status?.notes?.map((n, i) => (
            <div key={i} className="rounded-lg border border-amber-400/20 bg-amber-500/5 p-2 text-xs text-amber-100">
              {n}
            </div>
          ))}
          <div className="rounded-xl border border-white/10 bg-black/60">
            <div className="border-b border-white/10 px-3 py-2 font-mono text-[10px] uppercase tracking-widest text-slate-500">Sandbox log</div>
            <pre className="max-h-80 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-slate-400">
              {state.logs.slice(-200).map((l, i) => (
                <div key={i}>
                  <span className="text-slate-600">[{l.src}]</span> {l.line}
                </div>
              ))}
              {!state.logs.length && "Waiting for the sandbox…"}
            </pre>
          </div>
        </div>
      </div>
    );
  }

  // ── Intro ──
  const runs = config ? (isPro ? config.runsPerDay.pro : config.runsPerDay.free) : null;
  const minutes = config ? (isPro ? config.maxSessionMinutes.pro : config.maxSessionMinutes.free) : null;
  return (
    <div className="absolute inset-0 overflow-y-auto p-4 sm:p-8">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="space-y-3">
          <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.2em] text-violet-300">
            <Radar className="h-4 w-4" aria-hidden="true" /> Live X-ray
          </div>
          <h2 className="text-2xl font-semibold text-white">Use the app. Watch the code run.</h2>
          <p className="text-sm leading-relaxed text-slate-400">
            CodeAutopsy builds this repository in a private sandbox and opens the app here. Click a button and a 3D replay shows exactly
            which file and function handled it, every function it called, the request to the server, and what the server did, with the
            real arguments and return values.
          </p>
        </div>

        {otherRepoRunning && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-400/20 bg-amber-500/10 p-3 text-xs text-amber-100">
            <span>{state.repoKey} is still running in another session.</span>
            <button type="button" onClick={stopLive} className="rounded-md bg-white/10 px-2 py-1 hover:bg-white/20">
              Stop it
            </button>
          </div>
        )}
        {state.error && <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-100">{state.error}</div>}

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            disabled={!config?.enabled || isUpload}
            onClick={() => startLive(data.owner, data.repo, data.commitSha)}
            className="flex items-center gap-2 rounded-lg bg-violet-500 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-violet-500/20 transition-colors hover:bg-violet-400 disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-slate-500 disabled:shadow-none"
          >
            <Play className="h-4 w-4" /> Run {data.repo || "this repo"}
          </button>
          <button
            type="button"
            onClick={loadDemo}
            className="flex items-center gap-2 rounded-lg border border-white/15 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-white/5"
          >
            <Sparkles className="h-4 w-4" /> Watch a recorded demo
          </button>
        </div>
        {config && !config.enabled && <p className="text-xs text-slate-500">{config.message}</p>}
        {isUpload && <p className="text-xs text-slate-500">Live X-ray runs GitHub repositories. Uploaded ZIPs can&apos;t be run yet.</p>}
        {config?.enabled && runs !== null && (
          <p className="text-xs text-slate-500">
            {runs} runs a day on your plan, up to {minutes} minutes each. Requires signing in.
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          {[
            ["Runs", "Next.js, Vite, Create React App and Node servers such as Express, Fastify or NestJS. JavaScript and TypeScript."],
            ["Traces", "Clicks, form submits and typing, every function in your code they reach, fetch/XHR calls, API routes, server actions and SQL sent to Postgres or MySQL."],
            ["Stays private", "Each run gets its own short-lived sandbox. Secrets are never copied in; .env files come from the repo's examples."],
          ].map(([title, text]) => (
            <div key={title} className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="mb-1 text-xs font-semibold text-white">{title}</div>
              <p className="text-xs leading-relaxed text-slate-400">{text}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
