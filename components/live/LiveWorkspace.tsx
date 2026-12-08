"use client";
// components/live/LiveWorkspace.tsx
// Two modes. Use: the running app gets the space, with every interaction
// listed beside it. Replay: the 3D call path and the code side by side.
// The app stays mounted in both modes, so switching never reloads it.

import { useMemo, useRef, useState, type ReactNode } from "react";
import { AppWindow, Download, Ellipsis, ExternalLink, History, Upload, X } from "lucide-react";
import { buildInteractions, type ViewOptions } from "@/lib/live/trace";
import { clearInspected, exportRecording, isRecording, loadRecording, type LiveState } from "@/lib/live/store";
import { parseSrc } from "@/lib/live/inspect";
import BrowserWindow from "./BrowserWindow";
import InteractionFeed from "./InteractionFeed";
import Menu, { MenuItem } from "./Menu";
import ReplayView, { type Expand } from "./ReplayView";

function hasWebGL(): boolean {
  if (typeof document === "undefined") return true;
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

export type WorkspaceMode = "use" | "replay";

interface Props {
  state: LiveState;
  repo: { owner: string; repo: string; sha?: string } | null;
  /** The app is running and can be used. */
  live: boolean;
  /** Left side of the top bar: what's running and for how long. */
  status: ReactNode;
  /** Right side of the top bar: Stop, Close … */
  actions: ReactNode;
  /** Shown in place of the app when it isn't running (demo screenshot, ended session). */
  appPlaceholder?: ReactNode;
  /** Shown above the app in Use mode (missing settings). */
  banner?: ReactNode;
  initialMode?: WorkspaceMode;
}

export default function LiveWorkspace({ state, repo, live, status, actions, appPlaceholder, banner, initialMode = "use" }: Props) {
  const interactions = useMemo(
    () => buildInteractions(state.browser, state.server, state.clockOffsetMs),
    // version changes whenever events arrive
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.version, state.clockOffsetMs],
  );
  const list = useMemo(() => interactions.filter((i) => i.spanCount > 0 || i.type === "click" || i.type === "submit").reverse(), [interactions]);
  const newestAction = list.find((i) => i.type !== "load" && i.type !== "server") ?? list[0] ?? null;

  const [mode, setMode] = useState<WorkspaceMode>(initialMode);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [seen, setSeen] = useState<string[]>([]);
  const [opts, setOpts] = useState<ViewOptions>({ showRenders: false, showCallbacks: false });
  const [speed, setSpeed] = useState(1);
  const [view, setView] = useState<"3d" | "list">(() => (hasWebGL() ? "3d" : "list"));
  const [expand, setExpand] = useState<Expand>("none");
  // Inspect mode lasts until the app reports the element that was picked.
  const [inspectFrom, setInspectFrom] = useState<LiveState["inspected"] | undefined>(undefined);
  const inspecting = inspectFrom !== undefined && state.inspected === inspectFrom;
  const setInspecting = (on: boolean) => setInspectFrom(on ? state.inspected : undefined);
  const fileInput = useRef<HTMLInputElement>(null);

  // Replay shows what was picked; before that, the newest action (recordings).
  const replayId = selectedId ?? newestAction?.id ?? null;
  const interaction = list.find((i) => i.id === replayId) ?? null;
  const freshId = newestAction && !seen.includes(newestAction.id) ? newestAction.id : null;

  function openReplay(id?: string) {
    const target = id ?? replayId ?? newestAction?.id ?? null;
    if (target) {
      setSelectedId(target);
      setSeen((s) => (s.includes(target) ? s : [...s, target]));
    }
    setInspecting(false);
    setMode("replay");
  }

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

  const inspectedAt = parseSrc(state.inspected?.src);
  const tab = (active: boolean) =>
    `flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors ${active ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"}`;

  return (
    <div className="absolute inset-0 flex flex-col bg-[#0a0a0a]">
      <div className="flex flex-shrink-0 items-center gap-2 border-b border-white/10 bg-[#0d0d12] px-2 py-1.5 sm:px-3">
        <div className="min-w-0 flex-1">{status}</div>
        <div role="tablist" aria-label="Live X-ray view" className="flex flex-shrink-0 rounded-lg bg-white/5 p-0.5 ring-1 ring-white/10">
          <button type="button" role="tab" aria-selected={mode === "use"} onClick={() => setMode("use")} className={tab(mode === "use")}>
            <AppWindow className="h-3.5 w-3.5" aria-hidden="true" /> App
          </button>
          <button type="button" role="tab" aria-selected={mode === "replay"} onClick={() => openReplay()} className={tab(mode === "replay")}>
            <History className="h-3.5 w-3.5" aria-hidden="true" /> Replay
            {freshId && mode === "use" && <span className="h-1.5 w-1.5 rounded-full bg-pink-400" aria-label="New action to replay" />}
          </button>
        </div>
        <Menu title="Session" trigger={<Ellipsis className="h-4 w-4" />}>
          {(close) => (
            <>
              <MenuItem
                icon={<Download className="h-3.5 w-3.5 text-slate-400" />}
                label="Download this session"
                onSelect={() => {
                  close();
                  void download();
                }}
              />
              <MenuItem
                icon={<Upload className="h-3.5 w-3.5 text-slate-400" />}
                label="Open a saved session"
                onSelect={() => {
                  close();
                  fileInput.current?.click();
                }}
              />
            </>
          )}
        </Menu>
        <input ref={fileInput} type="file" accept="application/json" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        {actions}
      </div>

      <div className="relative min-h-0 flex-1">
        {/* Use: always mounted (hidden in replay) so the app keeps its state. */}
        <div
          className={
            mode === "use"
              ? "absolute inset-0 flex flex-col gap-2 p-2 sm:gap-3 sm:p-3 lg:flex-row [@media(orientation:landscape)_and_(max-height:540px)]:flex-row"
              : "hidden"
          }
        >
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
            {banner}
            <div className="min-h-0 flex-1">
              <BrowserWindow url={state.appUrl} live={live} placeholder={appPlaceholder} inspecting={inspecting} onInspectChange={setInspecting} />
            </div>
            {state.inspected && (
              <div className="flex flex-shrink-0 items-center gap-2 rounded-lg border border-violet-400/30 bg-violet-500/10 px-3 py-2 text-xs text-violet-100">
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-mono">&lt;{state.inspected.tag}&gt;</span>
                  {state.inspected.text ? ` "${state.inspected.text}"` : ""} is rendered at{" "}
                  <span className="font-mono text-white">{state.inspected.src || "an untagged element"}</span>
                </span>
                {inspectedAt && repo && (
                  <a
                    href={`https://github.com/${repo.owner}/${repo.repo}/blob/${repo.sha || "HEAD"}/${inspectedAt.file}#L${inspectedAt.line}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex-shrink-0 rounded p-1 hover:bg-white/10"
                    aria-label="Open on GitHub"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
                <button type="button" onClick={clearInspected} className="flex-shrink-0 rounded p-1 hover:bg-white/10" aria-label="Dismiss">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
          <InteractionFeed list={list} freshId={freshId} onReplay={openReplay} />
        </div>

        {mode === "replay" &&
          (interaction ? (
            <ReplayView
              key={`${interaction.id}|${opts.showRenders}|${opts.showCallbacks}`}
              interaction={interaction}
              list={list}
              repo={repo}
              live={live}
              opts={opts}
              speed={speed}
              view={view}
              expand={expand}
              onPick={(id) => openReplay(id)}
              onOpts={setOpts}
              onSpeed={setSpeed}
              onView={setView}
              onExpand={setExpand}
            />
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
              <History className="h-6 w-6 text-slate-500" aria-hidden="true" />
              <p className="max-w-xs text-sm text-slate-400">Nothing to replay yet. Use the app, then come back to watch what each click did.</p>
              <button type="button" onClick={() => setMode("use")} className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-slate-200 hover:bg-white/5">
                Go to the app
              </button>
            </div>
          ))}
      </div>
    </div>
  );
}
