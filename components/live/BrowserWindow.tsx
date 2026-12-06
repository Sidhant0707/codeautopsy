"use client";
// components/live/BrowserWindow.tsx
// The running app inside a browser-style frame. Back / forward / reload and
// inspect mode are sent to the CodeAutopsy runtime inside the app.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Crosshair, ExternalLink, Globe, RefreshCw } from "lucide-react";
import { onAppLocation, sendToApp } from "@/lib/live/store";

interface Props {
  url: string | null;
  live: boolean;
  /** Shown instead of the iframe (demo screenshot, "session ended" …). */
  placeholder?: ReactNode;
  inspecting: boolean;
  onInspectChange: (on: boolean) => void;
}

function pathOf(url: string | null): string {
  if (!url) return "";
  try {
    const u = new URL(url);
    return u.pathname + u.search + u.hash;
  } catch {
    return url;
  }
}

export default function BrowserWindow({ url, live, placeholder, inspecting, onInspectChange }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [address, setAddress] = useState(pathOf(url));
  const [editing, setEditing] = useState(false);

  useEffect(() => onAppLocation((u) => !editing && setAddress(pathOf(u))), [editing]);

  useEffect(() => {
    if (live) sendToApp(frame.current, { cmd: "inspect", on: inspecting });
  }, [inspecting, live]);

  const cmd = (c: Record<string, unknown>) => sendToApp(frame.current, c);
  const btn = "p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent transition-colors";

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-white/10 bg-[#111116] shadow-2xl">
      <div className="flex items-center gap-1 border-b border-white/10 bg-[#16161d] px-2 py-1.5 sm:gap-2 sm:px-3 sm:py-2">
        <div className="hidden gap-1.5 pr-1 sm:flex" aria-hidden="true">
          <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]/80" />
        </div>
        <button type="button" className={btn} disabled={!live} onClick={() => cmd({ cmd: "back" })} aria-label="Back">
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <button type="button" className={btn} disabled={!live} onClick={() => cmd({ cmd: "forward" })} aria-label="Forward">
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
        <button type="button" className={btn} disabled={!live} onClick={() => cmd({ cmd: "reload" })} aria-label="Reload">
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
        <form
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md bg-black/40 px-2.5 py-1 ring-1 ring-white/5 focus-within:ring-violet-400/50"
          onSubmit={(e) => {
            e.preventDefault();
            const path = address.startsWith("/") ? address : "/" + address;
            cmd({ cmd: "navigate", path });
            setEditing(false);
          }}
        >
          <Globe className="h-3 w-3 flex-shrink-0 text-slate-500" aria-hidden="true" />
          <input
            className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-slate-300 outline-none placeholder:text-slate-600"
            value={address}
            disabled={!live}
            onFocus={() => setEditing(true)}
            onBlur={() => setEditing(false)}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="/"
            aria-label="Address"
          />
        </form>
        <button
          type="button"
          className={`${btn} ${inspecting ? "bg-violet-500/20 text-violet-200" : ""}`}
          disabled={!live}
          onClick={() => onInspectChange(!inspecting)}
          aria-pressed={inspecting}
          title="Inspect: hover the app to see which file renders each element"
          aria-label="Inspect elements"
        >
          <Crosshair className="h-3.5 w-3.5" />
        </button>
        {live && url && (
          <a className={btn} href={url} target="_blank" rel="noreferrer" aria-label="Open the app in a new tab">
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
      <div className="relative min-h-0 flex-1 bg-white">
        {live && url ? (
          <iframe
            ref={frame}
            key={url}
            src={url}
            title="The repository's app, running in a sandbox"
            // The page is dark (color-scheme: dark). Reset it here so the app inside renders as in
            // its own tab: a dark-themed app with no background keeps its dark canvas instead of white.
            className="absolute inset-0 h-full w-full border-0 [color-scheme:normal]"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
            allow="clipboard-read; clipboard-write"
          />
        ) : (
          <div className="absolute inset-0 overflow-auto bg-[#0d0d12]">{placeholder}</div>
        )}
      </div>
    </div>
  );
}
