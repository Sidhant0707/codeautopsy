"use client";
// components/live/ReplayView.tsx
// Replay mode: the call path along the top, the 3D scene and the inspector side
// by side on wide screens (stacked on narrow ones), playback under the scene.
// Mounted per interaction (keyed), so switching clicks starts a fresh replay.

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { LocateFixed, Maximize2, Minimize2, Scan } from "lucide-react";
import { displayName, interactionLabel, playbackSteps, renderedComponents, type ViewOptions } from "@/lib/live/trace";
import { layoutScene } from "@/lib/live/layout";
import { callPath, firstStepIn, pickerLabels } from "@/lib/live/inspect";
import type { LiveInteraction } from "@/lib/live/types";
import CallPath from "./CallPath";
import Inspector from "./Inspector";
import ReplayToolbar from "./ReplayToolbar";

const CallScene3D = dynamic(() => import("./CallScene3D"), {
  ssr: false,
  loading: () => <div className="flex h-full items-center justify-center font-mono text-xs text-slate-500">Loading 3D view…</div>,
});

const STEP_MS = 1500;
const FIRST_STEP_MS = 900;

export type Expand = "none" | "scene" | "code";

interface Props {
  interaction: LiveInteraction;
  list: LiveInteraction[];
  repo: { owner: string; repo: string; sha?: string } | null;
  live: boolean;
  opts: ViewOptions;
  speed: number;
  view: "3d" | "list";
  expand: Expand;
  onPick: (id: string) => void;
  onOpts: (o: ViewOptions) => void;
  onSpeed: (s: number) => void;
  onView: (v: "3d" | "list") => void;
  onExpand: (e: Expand) => void;
}

export default function ReplayView(p: Props) {
  const { interaction, opts, speed, live, expand } = p;
  const steps = useMemo(() => playbackSteps(interaction, opts), [interaction, opts]);
  const layout = useMemo(() => (steps.length ? layoutScene(steps, interaction) : null), [steps, interaction]);
  const renders = useMemo(() => renderedComponents(interaction), [interaction]);

  const [current, setCurrent] = useState(-1);
  const [playing, setPlaying] = useState(true);
  /** A step the user picked (node, breadcrumb, file tab): shown until play resumes. */
  const [pinned, setPinned] = useState<number | null>(null);
  const [pausedForReading, setPausedForReading] = useState(false);
  const [follow, setFollow] = useState(true);
  const [recenter, setRecenter] = useState(0);

  const shown = pinned ?? current;
  // When the replay opens, the pointer is often already over the code (the
  // feed sits where the code appears); that isn't reading, so wait a moment.
  const mountedAt = useRef(0);
  useEffect(() => {
    mountedAt.current = performance.now();
  }, []);
  const path = useMemo(() => callPath(steps, shown), [steps, shown]);

  // Advance one step at a time. Live interactions keep growing while server
  // events arrive, so at the end wait briefly before stopping.
  useEffect(() => {
    if (!playing) return;
    if (current >= steps.length - 1) {
      const wait = live ? Math.max(0, 4000 - (Date.now() - interaction.end)) : 0;
      const t = setTimeout(() => setPlaying(false), wait);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setCurrent((c) => c + 1), (current < 0 ? FIRST_STEP_MS : STEP_MS) / speed);
    return () => clearTimeout(t);
  }, [playing, current, steps.length, speed, live, interaction.end]);

  const select = useCallback(
    (i: number) => {
      setPlaying(false);
      setPausedForReading(false);
      setPinned(i);
      if (i > current) setCurrent(i);
    },
    [current],
  );
  const togglePlay = useCallback(() => {
    setPausedForReading(false);
    setPinned(null);
    if (!playing && current >= steps.length - 1) setCurrent(-1);
    setPlaying((v) => !v);
  }, [playing, current, steps.length]);
  const step = useCallback(
    (delta: number) => {
      setPlaying(false);
      setPausedForReading(false);
      setPinned(null);
      setCurrent((c) => Math.max(-1, Math.min(steps.length - 1, (pinned ?? c) + delta)));
    },
    [steps.length, pinned],
  );

  // Space plays/pauses, arrows step (not while typing or inside the code view).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY|A)$/.test(t.tagName) || t.closest("[data-local-keys]"))) return;
      if (e.key === " ") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        step(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        step(-1);
      } else if (e.key === "Escape" && expand !== "none") {
        p.onExpand("none");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlay, step, expand, p]);

  // Reading the code pauses playback: moving the mouse over it pauses until the
  // pointer leaves; scrolling or touching it pauses until play is pressed.
  const onReadMove = (e: ReactPointerEvent) => {
    if (e.pointerType !== "mouse" || !playing || performance.now() - mountedAt.current < 800) return;
    if (Math.abs(e.movementX) + Math.abs(e.movementY) === 0) return;
    setPlaying(false);
    setPausedForReading(true);
  };
  const onReadTouch = (e: ReactPointerEvent) => {
    if (e.pointerType !== "mouse" && playing) setPlaying(false);
  };
  const onReadEnd = (e: ReactPointerEvent) => {
    if (e.pointerType === "mouse" && pausedForReading) {
      setPausedForReading(false);
      setPlaying(true);
    }
  };
  const onUserScroll = () => {
    setPausedForReading(false);
    setPlaying(false);
  };

  const toolbar = (
    <ReplayToolbar
      total={steps.length}
      current={shown}
      playing={playing}
      pausedForReading={pausedForReading}
      speed={speed}
      opts={opts}
      view={p.view}
      onRestart={() => {
        setPinned(null);
        setPausedForReading(false);
        setCurrent(-1);
        setPlaying(true);
        setFollow(true);
      }}
      onPrev={() => step(-1)}
      onNext={() => step(1)}
      onTogglePlay={togglePlay}
      onSeek={(i) => {
        setPlaying(false);
        setPinned(null);
        setPausedForReading(false);
        setCurrent(i);
      }}
      onSpeed={p.onSpeed}
      onOpts={p.onOpts}
      onView={p.onView}
    />
  );

  const labels = useMemo(() => pickerLabels(p.list), [p.list]);
  const ov = "rounded-md bg-black/60 p-1.5 text-slate-300 ring-1 ring-white/10 backdrop-blur transition-colors hover:text-white";

  return (
    <div className="absolute inset-0 flex flex-col">
      <div className="flex flex-shrink-0 items-center gap-2 border-b border-white/10 bg-[#0d0d12] px-2 py-1.5 sm:px-3">
        <select
          value={interaction.id}
          onChange={(e) => p.onPick(e.target.value)}
          aria-label="Interaction to replay"
          className="w-32 flex-shrink-0 truncate rounded-md bg-white/5 px-2 py-1 text-xs text-slate-200 ring-1 ring-white/10 sm:w-48"
        >
          {p.list.map((it) => (
            <option key={it.id} value={it.id}>
              {labels.get(it.id) ?? interactionLabel(it)}
            </option>
          ))}
        </select>
        <CallPath
          origin={interaction.type === "load" ? "Page load" : interaction.type === "server" ? "Request" : "Your action"}
          path={path}
          onSelect={select}
          onOrigin={() => {
            setPlaying(false);
            setPinned(null);
            setCurrent(-1);
          }}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row [@media(orientation:landscape)_and_(max-height:540px)]:flex-row">
        {expand !== "code" && (
          <div
            className={`flex min-h-0 min-w-0 flex-col ${
              expand === "scene"
                ? "flex-1"
                : "h-[36%] flex-shrink-0 md:h-[42%] lg:h-auto lg:flex-1 [@media(orientation:landscape)_and_(max-height:540px)]:h-auto [@media(orientation:landscape)_and_(max-height:540px)]:flex-1"
            }`}
          >
            <div className="relative min-h-0 flex-1 bg-[#07070c]">
              {steps.length === 0 ? (
                <div className="flex h-full items-center justify-center p-6 text-center text-xs text-slate-500">This action didn&apos;t run any traced code.</div>
              ) : p.view === "3d" && layout ? (
                <CallScene3D
                  layout={layout}
                  steps={steps}
                  current={current}
                  selected={pinned}
                  onSelect={select}
                  follow={follow}
                  onUserMove={() => setFollow(false)}
                  recenterKey={recenter}
                  sceneId={interaction.id + JSON.stringify(opts)}
                />
              ) : (
                <ol className="h-full overflow-auto p-3 font-mono text-[11px]">
                  {steps.map((s) => (
                    <li key={s.index}>
                      <button
                        type="button"
                        onClick={() => select(s.index)}
                        style={{ paddingLeft: 8 + s.depth * 14 }}
                        className={`w-full rounded py-0.5 pr-2 text-left ${
                          s.index === shown ? "bg-violet-500/25 text-white" : s.index <= current ? "text-slate-200 hover:bg-white/5" : "text-slate-600 hover:bg-white/5"
                        }`}
                      >
                        <span className={s.span.side === "server" ? "text-teal-300" : "text-violet-300"}>{s.span.side === "server" ? "▸ " : "› "}</span>
                        {displayName(s.span)}
                      </button>
                    </li>
                  ))}
                </ol>
              )}
              {p.view === "3d" && steps.length > 0 && (
                <>
                  <div className="absolute right-2 top-2 flex gap-1.5">
                    <button
                      type="button"
                      className={`${ov} ${follow ? "text-violet-200 ring-violet-400/40" : ""}`}
                      onClick={() => setFollow((f) => !f)}
                      aria-pressed={follow}
                      aria-label="Follow the active call"
                      title="Follow the active call"
                    >
                      <LocateFixed className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      className={ov}
                      onClick={() => {
                        setFollow(false);
                        setRecenter((r) => r + 1);
                      }}
                      aria-label="Show the whole call graph"
                      title="Show the whole call graph"
                    >
                      <Scan className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      className={ov}
                      onClick={() => p.onExpand(expand === "scene" ? "none" : "scene")}
                      aria-label={expand === "scene" ? "Show the code too" : "Give the 3D view the whole space"}
                      title={expand === "scene" ? "Show the code too" : "Give the 3D view the whole space"}
                    >
                      {expand === "scene" ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                    </button>
                  </div>
                  <div className="pointer-events-none absolute bottom-2 left-2 hidden gap-3 font-mono text-[10px] text-slate-500 sm:flex">
                    <span>
                      <span className="text-violet-300">━</span> call
                    </span>
                    <span>
                      <span className="text-sky-300">━</span> network
                    </span>
                    <span>
                      <span className="text-amber-300">━</span> data
                    </span>
                  </div>
                </>
              )}
            </div>
            {toolbar}
          </div>
        )}

        {expand !== "scene" && (
          <div
            onPointerMove={onReadMove}
            onPointerDown={onReadTouch}
            onPointerLeave={onReadEnd}
            className={`flex min-h-0 min-w-0 flex-col border-white/10 ${
              expand === "code"
                ? "flex-1"
                : "flex-1 border-t lg:w-[440px] lg:flex-none lg:border-l lg:border-t-0 xl:w-[520px] 2xl:w-[600px] [@media(orientation:landscape)_and_(max-height:540px)]:w-[50%] [@media(orientation:landscape)_and_(max-height:540px)]:flex-none [@media(orientation:landscape)_and_(max-height:540px)]:border-l [@media(orientation:landscape)_and_(max-height:540px)]:border-t-0"
            }`}
          >
            <div className="min-h-0 flex-1">
              <Inspector
                steps={steps}
                index={shown}
                interaction={interaction}
                repo={p.repo}
                renders={renders}
                showRenders={opts.showRenders}
                expanded={expand === "code"}
                onToggleExpand={() => p.onExpand(expand === "code" ? "none" : "code")}
                onPickFile={(f) => {
                  const i = firstStepIn(steps, f);
                  if (i >= 0) select(i);
                  else {
                    setPlaying(false);
                    setPinned(null);
                    setCurrent(-1);
                  }
                }}
                onUserScroll={onUserScroll}
              />
            </div>
            {expand === "code" && toolbar}
          </div>
        )}
      </div>
    </div>
  );
}
