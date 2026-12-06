"use client";
// components/live/CallPath.tsx
// Breadcrumb of the calls that led to the current step: click › handler › fn …

import { Fragment, useEffect, useRef } from "react";
import { ChevronRight } from "lucide-react";
import { displayName, type PlayStep } from "@/lib/live/trace";

interface Props {
  origin: string;
  path: PlayStep[];
  onSelect: (index: number) => void;
  onOrigin: () => void;
}

export default function CallPath({ origin, path, onSelect, onOrigin }: Props) {
  const ref = useRef<HTMLElement>(null);
  // The newest call is the interesting one: keep the end in view.
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [path]);

  const chip = (active: boolean, server = false) =>
    `flex-shrink-0 rounded-md px-1.5 py-1 font-mono text-[11px] transition-colors ${
      active ? "bg-violet-500/20 text-white ring-1 ring-violet-400/30" : `${server ? "text-teal-300/80" : "text-slate-400"} hover:bg-white/5 hover:text-white`
    }`;

  return (
    <nav
      ref={ref}
      aria-label="Call path"
      className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <button type="button" onClick={onOrigin} className={`${chip(path.length === 0)} text-pink-200/90`}>
        {origin}
      </button>
      {path.map((s, k) => (
        <Fragment key={s.index}>
          <ChevronRight className="h-3 w-3 flex-shrink-0 text-slate-600" aria-hidden="true" />
          <button
            type="button"
            onClick={() => onSelect(s.index)}
            className={chip(k === path.length - 1, s.span.side === "server")}
            aria-current={k === path.length - 1 ? "step" : undefined}
          >
            {displayName(s.span)}
          </button>
        </Fragment>
      ))}
    </nav>
  );
}
