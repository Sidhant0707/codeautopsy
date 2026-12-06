"use client";
// components/live/InteractionFeed.tsx
// Everything the user did in the app, newest first. A side rail on wide
// screens, a swipeable strip under the app on narrow ones.

import { AlertTriangle, ChevronRight, Keyboard, MousePointerClick, Server, Type, Zap } from "lucide-react";
import { interactionLabel } from "@/lib/live/trace";
import type { LiveInteraction } from "@/lib/live/types";

const TYPE_ICON = { click: MousePointerClick, submit: MousePointerClick, change: MousePointerClick, key: Keyboard, input: Type, load: Zap, server: Server };

interface Props {
  list: LiveInteraction[];
  /** The newest user action, highlighted until it's replayed. */
  freshId: string | null;
  onReplay: (id: string) => void;
}

export default function InteractionFeed({ list, freshId, onReplay }: Props) {
  return (
    <section
      aria-label="Interactions"
      className="flex flex-shrink-0 flex-col overflow-hidden rounded-xl border border-white/10 bg-[#111116] lg:w-72 xl:w-80 [@media(orientation:landscape)_and_(max-height:540px)]:w-56"
    >
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
        <span className="font-mono text-[10px] uppercase tracking-widest text-slate-400">Interactions</span>
        {list.length > 0 && <span className="font-mono text-[10px] text-slate-500">{list.length}</span>}
      </div>
      {list.length === 0 ? (
        <p className="px-3 py-3 text-xs leading-relaxed text-slate-500">Click or type in the app. Each action shows up here, ready to replay.</p>
      ) : (
        <ul className="flex gap-2 overflow-x-auto p-2 lg:flex-1 lg:flex-col lg:gap-1 lg:overflow-y-auto lg:overflow-x-hidden [@media(orientation:landscape)_and_(max-height:540px)]:flex-1 [@media(orientation:landscape)_and_(max-height:540px)]:flex-col [@media(orientation:landscape)_and_(max-height:540px)]:overflow-y-auto">
          {list.map((it) => {
            const Icon = TYPE_ICON[it.type];
            const fresh = it.id === freshId;
            return (
              <li key={it.id} className="w-60 flex-shrink-0 lg:w-auto [@media(orientation:landscape)_and_(max-height:540px)]:w-auto">
                <button
                  type="button"
                  onClick={() => onReplay(it.id)}
                  className={`group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                    fresh ? "bg-violet-500/15 ring-1 ring-violet-400/30" : "hover:bg-white/[0.05]"
                  }`}
                >
                  <Icon className={`h-4 w-4 flex-shrink-0 ${fresh ? "text-pink-300" : "text-slate-500"}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs text-slate-200">{interactionLabel(it)}</span>
                    <span className="block font-mono text-[10px] text-slate-500">
                      {it.spanCount} calls{it.serverSpanCount ? ` · ${it.serverSpanCount} server` : ""}
                    </span>
                  </span>
                  {it.errors.length > 0 && (
                    <span className="flex flex-shrink-0 items-center gap-0.5 rounded bg-red-500/15 px-1.5 py-0.5 font-mono text-[10px] text-red-300" title={it.errors[0]}>
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      {it.errors.length}
                    </span>
                  )}
                  <span className={`flex flex-shrink-0 items-center gap-0.5 font-mono text-[10px] ${fresh ? "text-violet-200" : "text-slate-500 group-hover:text-slate-200"}`}>
                    Replay <ChevronRight className="h-3 w-3" aria-hidden="true" />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
