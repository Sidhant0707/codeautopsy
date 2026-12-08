"use client";
// components/live/LivePanel.tsx
// "Live X-ray" tab: runs the analysed repository in a sandbox and replays every
// click through the code in 3D.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Loader2, LogIn, Play, Radar, Sparkles, Square, X } from "lucide-react";
import type { RepoData } from "@/lib/types/analyze";
import type { LiveAllowance } from "@/lib/live/config";
import { timeUntil } from "@/lib/live/inspect";
import { isRecording, loadRecording, resetLive, startLive, stopLive, useLiveStore } from "@/lib/live/store";
import type { LiveStage } from "@/lib/live/types";
import LiveWorkspace from "./LiveWorkspace";
import { EnvBanner, EnvBuildCard, EnvButton, EnvSheet } from "./EnvSettings";
import { groupEnv } from "@/lib/live/env";

interface PlanLimits {
  runsPerDay: number;
  maxSessionMinutes: number;
}

interface LiveConfig {
  enabled: boolean;
  provider: string;
  message: string | null;
  you: LiveAllowance;
  plans: { free: PlanLimits; pro: PlanLimits };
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

function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

function plural(n: number, one: string, many: string) {
  return n === 1 ? one : many;
}

/** The intro's line about what the visitor can run, from the server's own limits. */
function allowanceText(c: LiveConfig, now: number): string {
  const y = c.you;
  // The site-wide budget for free runs is spent; signed-out Specialist users still see this, hence the note.
  if (y.freePoolEmpty && (y.plan === "guest" || y.plan === "free")) {
    const proNote = c.plans.pro.runsPerDay > 0 ? " Specialist runs aren't affected." : "";
    return `Today's free runs are all used up. They reset in ${timeUntil(y.resetsAt, now)}, and the recorded demo still works.${proNote}`;
  }
  if (y.plan === "guest") {
    const f = c.plans.free;
    return f.runsPerDay > 0
      ? `Sign in to run your own repositories: ${f.runsPerDay} free ${plural(f.runsPerDay, "run", "runs")} a day, up to ${f.maxSessionMinutes} minutes each.`
      : "Running repositories is part of the Specialist plan.";
  }
  if (y.plan === "admin") return `No daily limit · up to ${y.maxSessionMinutes} minutes a run.`;
  if (y.runsPerDay === 0) return "Running repositories is part of the Specialist plan.";
  const perDay = y.runsPerDay ?? 0;
  if ((y.runsLeft ?? 0) > 0) {
    const left = y.runsLeft ?? 0;
    return perDay === 1
      ? `1 run left today · up to ${y.maxSessionMinutes} minutes.`
      : `${left} of ${perDay} runs left today · up to ${y.maxSessionMinutes} minutes each.`;
  }
  const upsell = y.plan === "free" && c.plans.pro.runsPerDay > perDay ? ` Specialist includes ${c.plans.pro.runsPerDay} runs a day.` : "";
  return `You've used today's ${plural(perDay, "run", "runs")}. ${plural(perDay, "It resets", "They reset")} in ${timeUntil(y.resetsAt, now)}.${upsell}`;
}

function DemoApp() {
  return (
    <div className="relative h-full w-full bg-[#f6f5f2]">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/live-demo/app.png" alt="The recorded todo app" className="h-full w-full object-contain object-top" />
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent p-3 text-xs text-white">
        Recorded session of a small Vite + Express todo app. Run your repo to use it live.
      </div>
    </div>
  );
}

export default function LivePanel({ data, isPro }: { data: RepoData; isPro: boolean }) {
  const state = useLiveStore();
  const [config, setConfig] = useState<LiveConfig | null>(null);
  const now = useNow(15_000);
  const isUpload = data.analysisCoverage?.source === "upload" || !data.owner || !data.repo;
  const repoKey = `${data.owner}/${data.repo}`;
  const repo = state.session
    ? { owner: state.session.owner, repo: state.session.repo, sha: state.session.commitSha }
    : state.mode === "demo"
      ? null
      : { owner: data.owner, repo: data.repo, sha: data.commitSha };

  // Refreshed whenever the intro shows, so "runs left" stays current.
  const showingIntro = state.mode === "idle";
  useEffect(() => {
    if (!showingIntro) return;
    let alive = true;
    fetch("/api/live/start", { cache: "no-store" })
      .then((r) => r.json())
      .then((c: LiveConfig) => alive && setConfig(c))
      .catch(() => {
        if (alive) setConfig(null);
      });
    return () => {
      alive = false;
    };
  }, [showingIntro]);

  const otherRepoRunning = state.mode === "running" && state.repoKey && state.repoKey !== repoKey;
  const ready = state.status?.stage === "ready";
  // App settings (environment variables): only for a sandbox that's running.
  const [envOpen, setEnvOpen] = useState(false);
  const openEnv = useCallback(() => setEnvOpen(true), []);
  const closeEnv = useCallback(() => setEnvOpen(false), []);
  const envNeeded = groupEnv(state.status?.env, state.envReads).needed.length;
  const envSheet =
    state.mode === "running" ? (
      <EnvSheet open={envOpen} onClose={closeEnv} status={state.status?.env} reads={state.envReads} stage={state.status?.stage} />
    ) : null;
  const actionBtn =
    "flex flex-shrink-0 items-center gap-1.5 rounded-md bg-white/5 px-2 py-1.5 text-xs text-slate-200 ring-1 ring-white/10 transition-colors hover:bg-white/10";

  // ── Workspace (live, ended or recorded) ──
  if (state.mode === "demo" || state.mode === "ended" || (state.mode === "running" && ready)) {
    let status: ReactNode;
    let actions: ReactNode;
    if (state.mode === "demo") {
      status = (
        <div className="flex min-w-0 items-center gap-2 text-xs text-violet-100">
          <Sparkles className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
          <span className="truncate">Recorded session{state.recording?.repo ? ` · ${state.recording.repo}` : ""}</span>
        </div>
      );
      actions = (
        <button type="button" onClick={resetLive} className={actionBtn} aria-label="Close the recording">
          <X className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Close</span>
        </button>
      );
    } else if (state.mode === "ended") {
      status = (
        <div className="flex min-w-0 items-center gap-2 text-xs text-slate-300">
          <span className="h-2 w-2 flex-shrink-0 rounded-full bg-slate-500" aria-hidden="true" />
          <span className="truncate" title={state.error ?? undefined}>
            Sandbox stopped{state.error ? ` · ${state.error}` : ""} · replays still work
          </span>
        </div>
      );
      actions = (
        <button type="button" onClick={resetLive} className={actionBtn}>
          <Play className="h-3.5 w-3.5" /> <span className="hidden sm:inline">New run</span>
        </button>
      );
    } else {
      const s = state.session;
      const left = s ? Math.max(0, Math.ceil((s.startedAt + s.maxSessionMs - now) / 60_000)) : null;
      status = (
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className="h-2 w-2 flex-shrink-0 animate-pulse rounded-full bg-emerald-400" aria-hidden="true" />
          {/* Phones: the page header already names the repo, so the bar keeps only the time left. */}
          <span className="hidden truncate text-slate-200 sm:inline">{state.repoKey}</span>
          <span className="sr-only sm:hidden">Sandbox running.</span>
          {state.status?.frontend?.kind && <span className="hidden flex-shrink-0 text-slate-500 md:inline">· {state.status.frontend.kind}</span>}
          {left !== null && (
            <span className={`flex-shrink-0 font-mono ${left <= 2 ? "text-amber-300" : "text-slate-500"}`}>
              <span className="hidden sm:inline">· </span>
              {left} min left
            </span>
          )}
        </div>
      );
      actions = (
        <>
          {state.status?.env && <EnvButton needed={envNeeded} onOpen={openEnv} />}
          <button type="button" onClick={stopLive} className={actionBtn} aria-label="Stop the sandbox">
            <Square className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Stop</span>
          </button>
        </>
      );
    }
    return (
      <>
        <LiveWorkspace
          key={state.mode === "demo" ? `demo:${state.recording?.recordedAt ?? ""}` : `run:${state.session?.sandboxId ?? ""}`}
          state={state}
          repo={repo}
          live={state.mode === "running" && ready}
          status={status}
          actions={actions}
          initialMode={state.mode === "running" ? "use" : "replay"}
          appPlaceholder={
            state.mode === "demo" ? <DemoApp /> : <div className="flex h-full items-center justify-center p-6 text-center text-sm text-slate-500">The app is no longer running.</div>
          }
          banner={state.mode === "running" ? <EnvBanner status={state.status?.env} reads={state.envReads} onOpen={openEnv} /> : null}
        />
        {envSheet}
      </>
    );
  }

  // ── Building ──
  if (state.mode === "starting" || state.mode === "running") {
    const stage = state.status?.stage ?? "booting";
    const failed = stage === "failed";
    const idx = Math.max(0, STAGES.findIndex((s) => s.id === stage));
    const label = failed ? "Couldn't start" : STAGES[idx]?.label;
    // A failed sandbox stays up so settings can be added and the app restarted;
    // closing it stops the sandbox right away instead of leaving it idle.
    const closeFailed = async () => {
      await stopLive();
      resetLive();
    };
    return (
      <>
      <div className="absolute inset-0 flex flex-col gap-4 p-3 sm:p-6 lg:p-8">
        <div className="mx-auto flex w-full max-w-3xl flex-shrink-0 flex-col gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate text-base font-semibold text-white sm:text-lg">{failed ? "The app couldn't start" : `Running ${state.repoKey}`}</h2>
              <p className="mt-1 text-xs text-slate-400 sm:text-sm">{state.mode === "starting" ? "Creating a sandbox…" : state.status?.message || "Connecting to the sandbox…"}</p>
            </div>
            <button type="button" onClick={failed ? closeFailed : stopLive} className={actionBtn}>
              <Square className="h-3.5 w-3.5" /> {failed ? "Close" : "Stop"}
            </button>
          </div>
          <div>
            <ol className="flex gap-1" aria-label="Progress">
              {STAGES.map((s, i) => (
                <li
                  key={s.id}
                  title={s.label}
                  aria-current={i === idx ? "step" : undefined}
                  className={`h-1.5 flex-1 rounded-full ${
                    failed && i === idx ? "bg-red-400" : i < idx || stage === "ready" ? "bg-emerald-400/80" : i === idx ? "animate-pulse bg-violet-400" : "bg-white/10"
                  }`}
                >
                  <span className="sr-only">{s.label}</span>
                </li>
              ))}
            </ol>
            <div className="mt-2 flex items-center gap-2 text-xs text-slate-300">
              {failed ? (
                <AlertTriangle className="h-3.5 w-3.5 text-red-300" aria-hidden="true" />
              ) : stage === "ready" ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
              ) : (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-300" aria-hidden="true" />
              )}
              <span>
                Step {Math.min(idx + 1, STAGES.length)} of {STAGES.length}: {label}
              </span>
            </div>
          </div>
          {failed && state.error && <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-100">{state.error}</div>}
          {state.status?.notes?.map((n, i) => (
            <div key={i} className="rounded-lg border border-amber-400/20 bg-amber-500/5 p-2 text-xs text-amber-100">
              {n}
            </div>
          ))}
          {state.mode === "running" && <EnvBuildCard status={state.status?.env} reads={state.envReads} stage={stage} onOpen={openEnv} />}
        </div>
        <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col rounded-xl border border-white/10 bg-black/60">
          <div className="flex-shrink-0 border-b border-white/10 px-3 py-2 font-mono text-[10px] uppercase tracking-widest text-slate-500">Sandbox log</div>
          <pre className="min-h-0 flex-1 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-slate-400">
            {state.logs.slice(-300).map((l, i) => (
              <div key={i}>
                <span className="text-slate-600">[{l.src}]</span> {l.line}
              </div>
            ))}
            {!state.logs.length && "Waiting for the sandbox…"}
          </pre>
        </div>
      </div>
      {envSheet}
      </>
    );
  }

  // ── Intro ──
  const you = config?.you;
  const blocked = !config?.enabled || isUpload || (you && you.plan !== "guest" && you.plan !== "admin" && (you.runsPerDay === 0 || you.runsLeft === 0));
  const proOnly = !!you && you.plan === "free" && you.runsPerDay === 0;
  const primary =
    "flex items-center gap-2 rounded-lg bg-violet-500 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-violet-500/20 transition-colors hover:bg-violet-400";
  return (
    <div className="absolute inset-0 overflow-y-auto p-4 sm:p-8">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="space-y-3">
          <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.2em] text-violet-300">
            <Radar className="h-4 w-4" aria-hidden="true" /> Live X-ray
          </div>
          <h2 className="text-xl font-semibold text-white sm:text-2xl">Use the app. Watch the code run.</h2>
          <p className="text-sm leading-relaxed text-slate-400">
            CodeAutopsy builds this repository in a private sandbox and opens the app here. Click a button, then replay it: a 3D view shows the path
            through your files while the code beside it highlights each function as it runs, with the real arguments and return values.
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
          {config?.enabled && you?.plan === "guest" && !isUpload ? (
            <a
              href="/login"
              className={primary}
              onClick={(e) => {
                // Come back to this repository after signing in.
                e.preventDefault();
                window.location.href = `/login?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`;
              }}
            >
              <LogIn className="h-4 w-4" /> Sign in to run
            </a>
          ) : proOnly ? (
            <a href="/pricing" className={primary}>
              See plans
            </a>
          ) : (
            <button
              type="button"
              disabled={!!blocked || !config}
              onClick={() => startLive(data.owner, data.repo, data.commitSha)}
              className={`${primary} disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-slate-500 disabled:shadow-none`}
            >
              <Play className="h-4 w-4" /> Run {data.repo || "this repo"}
            </button>
          )}
          <button type="button" onClick={loadDemo} className="flex items-center gap-2 rounded-lg border border-white/15 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-white/5">
            <Sparkles className="h-4 w-4" /> Watch a recorded demo
          </button>
        </div>
        {config && !config.enabled && <p className="text-xs text-slate-500">{config.message}</p>}
        {isUpload && <p className="text-xs text-slate-500">Live X-ray runs GitHub repositories. Uploaded ZIPs can&apos;t be run yet.</p>}
        {config?.enabled && !isUpload && <p className="text-xs text-slate-500">{allowanceText(config, now)}</p>}
        {!config && isPro && <p className="text-xs text-slate-500">Checking your Live X-ray runs…</p>}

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
