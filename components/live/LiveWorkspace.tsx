"use client";
// components/live/LiveWorkspace.tsx
// The running app on the left, the 3D replay of the selected interaction on the
// right, with playback controls, the list of interactions and step details.

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Box,
  Download,
  Eye,
  EyeOff,
  Keyboard,
  ListTree,
  LocateFixed,
  MousePointerClick,
  Pause,
  Play,
  RotateCcw,
  Scan,
  Server,
  SkipBack,
  SkipForward,
  Type,
  Upload,
  Zap,
} from "lucide-react";
import { buildInteractions, displayName, interactionLabel, playbackSteps, renderedComponents, type ViewOptions } from "@/lib/live/trace";
import { layoutScene } from "@/lib/live/layout";
import { exportRecording, isRecording, loadRecording, type LiveState } from "@/lib/live/store";
import type { LiveInteraction } from "@/lib/live/types";
import BrowserWindow from "./BrowserWindow";
import StepDetails from "./StepDetails";

const CallScene3D = dynamic(() => import("./CallScene3D"), {
  ssr: false,
  loading: () => <div className="flex h-full items-center justify-center font-mono text-xs text-slate-500">Loading 3D view…</div>,
});

function hasWebGL(): boolean {
  if (typeof document === "undefined") return true;
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

const TYPE_ICON = { click: MousePointerClick, submit: MousePointerClick, change: MousePointerClick, key: Keyboard, input: Type, load: Zap, server: Server };

interface Props {
  state: LiveState;
  repo: { owner: string; repo: string; sha?: string } | null;
  live: boolean;
  appPlaceholder?: ReactNode;
  banner?: ReactNode;
}

export default function LiveWorkspace({ state, repo, live, appPlaceholder, banner }: Props) {
  const interactions = useMemo(
    () => buildInteractions(state.browser, state.server, state.clockOffsetMs),
    // version changes whenever events arrive
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.version, state.clockOffsetMs],
  );
  const list = useMemo(
    () => interactions.filter((i) => i.spanCount > 0 || i.type === "click" || i.type === "submit").reverse(),
    [interactions],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [followNew, setFollowNew] = useState(true);
  const lastCount = useRef(0);

  // Jump to the newest user action when one arrives (unless the user picked another one).
  useEffect(() => {
    if (!list.length) return;
    const newest = list.find((i) => i.type !== "load" && i.type !== "server") ?? list[0];
    if (!selectedId || (followNew && list.length > lastCount.current && newest.id !== selectedId)) setSelectedId(newest.id);
    lastCount.current = list.length;
  }, [list, selectedId, followNew]);

  const interaction: LiveInteraction | null = list.find((i) => i.id === selectedId) ?? null;

  const [opts, setOpts] = useState<ViewOptions>({ showRenders: false, showCallbacks: false });
  const steps = useMemo(() => (interaction ? playbackSteps(interaction, opts) : []), [interaction, opts]);
  const layout = useMemo(() => (interaction && steps.length ? layoutScene(steps, interaction) : null), [interaction, steps]);
  const renders = useMemo(() => (interaction ? renderedComponents(interaction) : []), [interaction]);

  const [current, setCurrent] = useState(-1);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [follow, setFollow] = useState(true);
  const [recenter, setRecenter] = useState(0);
  const [view, setView] = useState<"3d" | "list">(() => (hasWebGL() ? "3d" : "list"));
  const [inspecting, setInspecting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // Restart playback when a different interaction (or filter) is selected.
  useEffect(() => {
    setCurrent(-1);
    setPlaying(true);
    setSelectedStep(null);
    setFollow(true);
  }, [interaction?.id, opts]);

  useEffect(() => {
    if (!playing) return;
    if (current >= steps.length - 1) {
      // Live interactions keep growing while server events arrive; wait for them.
      if (!live || (interaction && Date.now() - interaction.end > 4000)) setPlaying(false);
      return;
    }
    const t = setTimeout(() => setCurrent((c) => c + 1), (current < 0 ? 800 : 1000) / speed);
    return () => clearTimeout(t);
  }, [playing, current, steps.length, speed, live, interaction]);

  useEffect(() => {
    if (state.inspected) setInspecting(false);
  }, [state.inspected]);

  const detail = selectedStep ?? (current >= 0 ? current : null);
  const step = detail !== null ? steps[detail] ?? null : null;
  const ctl = "p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-white/10 disabled:opacity-30 transition-colors";
  const chip = (on: boolean) =>
    `flex items-center gap-1 rounded-md px-2 py-1 font-mono text-[10px] uppercase tracking-wider transition-colors ${
      on ? "bg-violet-500/20 text-violet-200 ring-1 ring-violet-400/30" : "text-slate-400 hover:text-white hover:bg-white/5"
    }`;

  async function download() {
    const rec = await exportRecording(interactions.flatMap((i) => i.files));
    const blob = new Blob([JSON.stringify(rec)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `codeautopsy-live-${(repo?.repo || "session").replace(/[^\w-]/g, "")}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  async function upload(file: File) {
    try {
      const data = JSON.parse(await file.text());
      if (isRecording(data)) loadRecording(data, "demo");
    } catch {
      /* not a recording */
    }
  }

  return (
    <div className="absolute inset-0 flex flex-col gap-3 overflow-y-auto p-3 sm:p-4">
      {banner}
      <div className="grid shrink-0 gap-3 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        {/* Left: the app + interactions */}
        <div className="flex flex-col gap-3">
          <div className="h-[420px] shrink-0 lg:h-[480px]">
            <BrowserWindow url={state.appUrl} live={live} placeholder={appPlaceholder} inspecting={inspecting} onInspectChange={setInspecting} />
          </div>
          {state.inspected && (
            <div className="rounded-lg border border-violet-400/30 bg-violet-500/10 p-3 text-xs text-violet-100">
              <span className="font-mono">&lt;{state.inspected.tag}&gt;</span> {state.inspected.text && `“${state.inspected.text}” `}is rendered at{" "}
              <span className="font-mono text-white">{state.inspected.src || "an untagged element"}</span>
            </div>
          )}
          <div className="rounded-xl border border-white/10 bg-[#111116]">
            <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
              <span className="font-mono text-[10px] uppercase tracking-widest text-slate-400">Interactions</span>
              <div className="flex items-center gap-1">
                <button type="button" className={chip(followNew)} onClick={() => setFollowNew((v) => !v)} title="Jump to each new click automatically">
                  Auto
                </button>
                <button type="button" className={ctl} onClick={download} disabled={!interactions.length} aria-label="Download this session" title="Download this session">
                  <Download className="h-3.5 w-3.5" />
                </button>
                <button type="button" className={ctl} onClick={() => fileInput.current?.click()} aria-label="Open a saved session" title="Open a saved session">
                  <Upload className="h-3.5 w-3.5" />
                </button>
                <input ref={fileInput} type="file" accept="application/json" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
              </div>
            </div>
            <ul className="max-h-56 overflow-y-auto">
              {list.length === 0 && <li className="px-3 py-4 text-xs text-slate-500">Nothing yet. Click something in the app.</li>}
              {list.map((it) => {
                const Icon = TYPE_ICON[it.type];
                const active = it.id === interaction?.id;
                return (
                  <li key={it.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(it.id);
                        setFollowNew(false);
                      }}
                      className={`flex w-full items-center gap-2 px-3 py-2 text-left transition-colors ${active ? "bg-white/[0.07]" : "hover:bg-white/[0.04]"}`}
                    >
                      <Icon className={`h-3.5 w-3.5 flex-shrink-0 ${active ? "text-pink-300" : "text-slate-500"}`} aria-hidden="true" />
                      <span className={`min-w-0 flex-1 truncate text-xs ${active ? "text-white" : "text-slate-300"}`}>{interactionLabel(it)}</span>
                      {it.errors.length > 0 && <AlertTriangle className="h-3.5 w-3.5 text-red-400" aria-label="Has errors" />}
                      <span className="flex-shrink-0 font-mono text-[10px] text-slate-500">
                        {it.spanCount} calls{it.serverSpanCount ? ` · ${it.serverSpanCount} server` : ""}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>

        {/* Right: replay */}
        <div className="flex flex-col gap-3">
          <div className="relative h-[420px] shrink-0 overflow-hidden rounded-xl border border-white/10 bg-[#07070c] lg:h-[480px]">
            {interaction && layout && view === "3d" && (
              <CallScene3D
                layout={layout}
                steps={steps}
                current={current}
                selected={selectedStep}
                onSelect={(i) => {
                  setSelectedStep(i);
                  setPlaying(false);
                }}
                follow={follow}
                onUserMove={() => setFollow(false)}
                recenterKey={recenter}
                sceneId={interaction.id + JSON.stringify(opts)}
              />
            )}
            {interaction && view === "list" && (
              <ol className="h-full overflow-auto px-3 pb-3 pt-12 font-mono text-[11px]">
                {steps.map((s) => (
                  <li key={s.index}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedStep(s.index);
                        setPlaying(false);
                      }}
                      style={{ paddingLeft: 8 + s.depth * 14 }}
                      className={`w-full rounded py-0.5 pr-2 text-left ${
                        s.index === detail ? "bg-violet-500/25 text-white" : s.index <= current ? "text-slate-200 hover:bg-white/5" : "text-slate-600 hover:bg-white/5"
                      }`}
                    >
                      <span className={s.span.side === "server" ? "text-teal-300" : "text-violet-300"}>{s.span.side === "server" ? "▸ " : "› "}</span>
                      {displayName(s.span)}
                      <span className="text-slate-500"> {s.span.file ? `${s.span.file.split("/").pop()}:${s.span.line}` : s.span.http?.status ? `→ ${s.span.http.status}` : ""}</span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
            {!interaction && (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                <MousePointerClick className="h-6 w-6 text-pink-300" aria-hidden="true" />
                <p className="max-w-xs text-sm text-slate-400">Click a button in the app. Its path through the code appears here in 3D.</p>
              </div>
            )}
            {interaction && (
              <div className="pointer-events-none absolute left-3 top-3 max-w-[70%] rounded-md bg-black/60 px-2.5 py-1.5 font-mono text-[11px] text-slate-300 ring-1 ring-white/10">
                {current < 0 ? (
                  <span>{interactionLabel(interaction)}</span>
                ) : (
                  <span>
                    <span className="text-slate-500">
                      {current + 1}/{steps.length}
                    </span>{" "}
                    <span className="text-white">{steps[current] ? displayName(steps[current].span) : ""}</span>
                    {steps[current]?.span.file && <span className="text-slate-500"> · {steps[current].span.file?.split("/").pop()}</span>}
                  </span>
                )}
              </div>
            )}
            {interaction && view === "3d" && (
              <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap gap-3 font-mono text-[10px] text-slate-500">
                <span><span className="text-violet-300">━</span> call</span>
                <span><span className="text-sky-300">━</span> network</span>
                <span><span className="text-amber-300">━</span> data</span>
              </div>
            )}
          </div>

          {/* Playback */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-[#111116] px-3 py-2">
            <button type="button" className={ctl} onClick={() => { setCurrent(-1); setSelectedStep(null); setPlaying(true); setFollow(true); }} disabled={!steps.length} aria-label="Replay from the start">
              <RotateCcw className="h-4 w-4" />
            </button>
            <button type="button" className={ctl} onClick={() => { setPlaying(false); setSelectedStep(null); setCurrent((c) => Math.max(-1, c - 1)); }} disabled={current < 0} aria-label="Previous step">
              <SkipBack className="h-4 w-4" />
            </button>
            <button
              type="button"
              className={`${ctl} bg-white/5`}
              onClick={() => {
                if (!playing && current >= steps.length - 1) setCurrent(-1);
                setSelectedStep(null);
                setPlaying((p) => !p);
              }}
              disabled={!steps.length}
              aria-label={playing ? "Pause" : "Play"}
            >
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>
            <button type="button" className={ctl} onClick={() => { setPlaying(false); setSelectedStep(null); setCurrent((c) => Math.min(steps.length - 1, c + 1)); }} disabled={current >= steps.length - 1} aria-label="Next step">
              <SkipForward className="h-4 w-4" />
            </button>
            <input
              type="range"
              min={-1}
              max={Math.max(0, steps.length - 1)}
              value={current}
              onChange={(e) => {
                setPlaying(false);
                setSelectedStep(null);
                setCurrent(Number(e.target.value));
              }}
              className="mx-1 min-w-[80px] flex-1 accent-violet-400"
              aria-label="Step"
              disabled={!steps.length}
            />
            <select
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
              className="rounded-md bg-black/40 px-1.5 py-1 font-mono text-[10px] text-slate-300 ring-1 ring-white/10"
              aria-label="Speed"
            >
              <option value={0.5}>0.5×</option>
              <option value={1}>1×</option>
              <option value={2}>2×</option>
              <option value={4}>4×</option>
            </select>
            <div className="flex items-center gap-1">
              <button type="button" className={chip(opts.showRenders)} onClick={() => setOpts((o) => ({ ...o, showRenders: !o.showRenders }))} title="Show React component renders">
                {opts.showRenders ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />} Renders
              </button>
              <button type="button" className={chip(opts.showCallbacks)} onClick={() => setOpts((o) => ({ ...o, showCallbacks: !o.showCallbacks }))} title="Show small callbacks (map, filter, then …)">
                Callbacks
              </button>
              <button type="button" className={chip(follow)} onClick={() => setFollow((f) => !f)} title="Keep the camera on the active call" disabled={view !== "3d"}>
                <LocateFixed className="h-3 w-3" /> Follow
              </button>
              <button
                type="button"
                className={chip(false)}
                onClick={() => {
                  setFollow(false);
                  setRecenter((r) => r + 1);
                }}
                title="Show the whole call graph"
                disabled={view !== "3d"}
              >
                <Scan className="h-3 w-3" /> Overview
              </button>
              <button type="button" className={chip(view === "list")} onClick={() => setView((v) => (v === "3d" ? "list" : "3d"))} title="Switch between 3D and list view">
                {view === "3d" ? <ListTree className="h-3 w-3" /> : <Box className="h-3 w-3" />} {view === "3d" ? "List" : "3D"}
              </button>
            </div>
          </div>

          {!opts.showRenders && renders.length > 0 && (
            <div className="font-mono text-[10px] text-slate-500">Re-rendered afterwards: {renders.slice(0, 8).join(", ")}{renders.length > 8 ? "…" : ""}</div>
          )}
          {interaction && interaction.errors.length > 0 && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
              {interaction.errors.slice(0, 3).map((e, i) => (
                <div key={i}>{e}</div>
              ))}
            </div>
          )}

          <div className="rounded-xl border border-white/10 bg-[#111116]">
            <StepDetails step={step} interaction={interaction} repo={repo} />
          </div>
        </div>
      </div>
    </div>
  );
}
