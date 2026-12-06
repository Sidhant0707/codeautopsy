"use client";
// components/live/CodeView.tsx
// A file's source with the current line highlighted, like a debugger. Moving
// within the same file glides to the new line; switching files jumps.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { fetchSource, useLiveStore } from "@/lib/live/store";

const MAX_LINES = 4000;
const TOKEN =
  /(\/\/.*$)|(\/\*.*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(import|from|export|default|const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|async|await|new|try|catch|finally|throw|class|extends|implements|interface|type|enum|typeof|instanceof|in|of|yield|null|undefined|true|false|this)\b|(\b\d[\d_.]*\b)|(<\/?[A-Z][\w.]*)/g;

/** Light syntax colouring for one line (no HTML strings: React spans only). */
function highlight(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of line.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    if (at > last) out.push(line.slice(last, at));
    const cls = m[1] || m[2] ? "text-slate-500 italic" : m[3] ? "text-amber-200/90" : m[4] ? "text-violet-300" : m[5] ? "text-sky-300" : "text-teal-300";
    out.push(
      <span key={k++} className={cls}>
        {m[0]}
      </span>,
    );
    last = at + m[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

interface Props {
  file: string | null;
  line: number | null;
  /** Called when the reader scrolls the code (so playback can pause). */
  onUserScroll?: () => void;
}

export default function CodeView({ file, line, onUserScroll }: Props) {
  const { sources } = useLiveStore();
  const text = file ? sources[file] : undefined;
  // Keyed by file so an old failure never shows for another file.
  const [failed, setFailed] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const shownFile = useRef<string | null>(null);

  useEffect(() => {
    if (!file || text !== undefined) return;
    let alive = true;
    fetchSource(file).then((t) => {
      if (alive && t === null) setFailed(file);
    });
    return () => {
      alive = false;
    };
  }, [file, text]);

  const { lines, first } = useMemo(() => {
    if (text === undefined) return { lines: [] as string[], first: 1 };
    const all = text.split("\n");
    if (all.length <= MAX_LINES) return { lines: all, first: 1 };
    const start = Math.max(0, Math.min(all.length - MAX_LINES, (line ?? 1) - MAX_LINES / 2));
    return { lines: all.slice(start, start + MAX_LINES), first: start + 1 };
  }, [text, line]);

  // Keep the current line about a third of the way down.
  useEffect(() => {
    const el = box.current;
    if (!el || !line || !lines.length) return;
    const target = el.querySelector<HTMLElement>(`[data-line="${line}"]`);
    if (!target) return;
    const sameFile = shownFile.current === file;
    shownFile.current = file;
    el.scrollTo({ top: Math.max(0, target.offsetTop - el.clientHeight * 0.35), behavior: sameFile ? "smooth" : "auto" });
  }, [file, line, lines]);

  if (!file) {
    return <div className="flex h-full items-center justify-center p-6 text-center text-xs text-slate-500">No source for this step.</div>;
  }
  if (text === undefined) {
    return failed === file ? (
      <div className="flex h-full items-center justify-center p-6 text-center text-xs text-slate-500">
        Couldn&apos;t load the source of {file.split("/").pop()}.
      </div>
    ) : (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-500">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Loading {file.split("/").pop()}…
      </div>
    );
  }

  return (
    <div
      ref={box}
      tabIndex={0}
      data-local-keys
      onWheel={onUserScroll}
      onTouchMove={onUserScroll}
      onKeyDown={(e) => {
        if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(e.key)) onUserScroll?.();
      }}
      className="relative h-full overflow-auto py-2 font-mono text-[12px] leading-[1.65] text-slate-300 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-violet-400/40"
      aria-label={`Source of ${file}`}
    >
      {first > 1 && <div className="px-4 pb-1 text-[11px] text-slate-600">Showing lines {first}–{first + lines.length - 1}</div>}
      {lines.map((l, i) => {
        const n = first + i;
        const active = n === line;
        return (
          <div
            key={n}
            data-line={n}
            className={`flex min-w-max ${active ? "bg-violet-500/15 shadow-[inset_2px_0_0_0_rgb(167,139,250)]" : ""}`}
          >
            <span className={`w-12 flex-shrink-0 select-none pr-3 text-right ${active ? "text-violet-200" : "text-slate-600"}`}>{n}</span>
            <span className="whitespace-pre pr-6">{highlight(l)}</span>
          </div>
        );
      })}
    </div>
  );
}
