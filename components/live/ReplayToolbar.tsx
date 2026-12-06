"use client";
// components/live/ReplayToolbar.tsx
// Playback controls under the replay, with the view options in one menu.

import { Box, ListTree, Pause, Play, RotateCcw, SkipBack, SkipForward, SlidersHorizontal } from "lucide-react";
import type { ViewOptions } from "@/lib/live/trace";
import Menu, { MenuItem, MenuLabel, MenuToggle } from "./Menu";

interface Props {
  total: number;
  current: number;
  playing: boolean;
  pausedForReading: boolean;
  speed: number;
  opts: ViewOptions;
  view: "3d" | "list";
  onRestart: () => void;
  onPrev: () => void;
  onNext: () => void;
  onTogglePlay: () => void;
  onSeek: (i: number) => void;
  onSpeed: (s: number) => void;
  onOpts: (o: ViewOptions) => void;
  onView: (v: "3d" | "list") => void;
}

const SPEEDS = [0.5, 1, 2];

export default function ReplayToolbar(p: Props) {
  const btn = "rounded-md p-2 text-slate-300 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent";
  return (
    <div className="flex flex-shrink-0 items-center gap-0.5 border-t border-white/10 bg-[#0d0d12] px-1.5 py-1 sm:gap-1 sm:px-2">
      <button type="button" className={`${btn} hidden sm:block`} onClick={p.onRestart} disabled={!p.total} aria-label="Replay from the start" title="Replay from the start">
        <RotateCcw className="h-4 w-4" />
      </button>
      <button type="button" className={btn} onClick={p.onPrev} disabled={p.current < 0} aria-label="Previous step" title="Previous step (←)">
        <SkipBack className="h-4 w-4" />
      </button>
      <button
        type="button"
        className={`${btn} bg-white/5`}
        onClick={p.onTogglePlay}
        disabled={!p.total}
        aria-label={p.playing ? "Pause" : "Play"}
        title={p.playing ? "Pause (space)" : "Play (space)"}
      >
        {p.playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
      </button>
      <button type="button" className={btn} onClick={p.onNext} disabled={p.current >= p.total - 1} aria-label="Next step" title="Next step (→)">
        <SkipForward className="h-4 w-4" />
      </button>
      <input
        type="range"
        min={-1}
        max={Math.max(0, p.total - 1)}
        value={p.current}
        onChange={(e) => p.onSeek(Number(e.target.value))}
        className="mx-1.5 min-w-0 flex-1 accent-violet-400"
        aria-label="Step"
        disabled={!p.total}
      />
      <span className="w-14 flex-shrink-0 text-right font-mono text-[11px] text-slate-400" aria-live="polite">
        {Math.max(0, p.current + 1)}/{p.total}
      </span>
      {p.pausedForReading && <span className="hidden flex-shrink-0 pl-2 text-[11px] text-slate-500 xl:inline">Paused while you read</span>}
      <Menu title="View options" up trigger={<SlidersHorizontal className="h-4 w-4" />} triggerClassName={btn}>
        {(close) => (
          <>
            <MenuLabel>Speed</MenuLabel>
            <div className="flex gap-1 px-2 pb-1">
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => p.onSpeed(s)}
                  className={`flex-1 rounded-md py-1 font-mono text-[11px] ${p.speed === s ? "bg-violet-500/25 text-white ring-1 ring-violet-400/40" : "text-slate-400 hover:bg-white/10"}`}
                >
                  {s}×
                </button>
              ))}
            </div>
            <MenuLabel>Show</MenuLabel>
            <MenuToggle label="Component renders" hint="React re-renders after the action" checked={p.opts.showRenders} onChange={(v) => p.onOpts({ ...p.opts, showRenders: v })} />
            <MenuToggle label="Small callbacks" hint="map, filter, then …" checked={p.opts.showCallbacks} onChange={(v) => p.onOpts({ ...p.opts, showCallbacks: v })} />
            <div className="my-1 border-t border-white/10" />
            <MenuItem
              icon={p.view === "3d" ? <ListTree className="h-3.5 w-3.5 text-slate-400" /> : <Box className="h-3.5 w-3.5 text-slate-400" />}
              label={p.view === "3d" ? "Show as a list" : "Show in 3D"}
              onSelect={() => {
                p.onView(p.view === "3d" ? "list" : "3d");
                close();
              }}
            />
          </>
        )}
      </Menu>
    </div>
  );
}
