// lib/live/inspect.ts
// Pure helpers for the Live X-ray inspector: the call path to a step, which
// file and line the code view shows, and the files an interaction touched.

import { interactionLabel, type PlayStep } from "./trace";
import type { LiveInteraction } from "./types";

export interface CodeFocus {
  file: string;
  line: number;
}

/** "path/to/File.tsx:20" (from data-ca-src) → { file, line }. */
export function parseSrc(src?: string | null): CodeFocus | null {
  if (!src) return null;
  const m = /^(.*?):(\d+)(?::\d+)?$/.exec(src);
  if (!m || !m[1]) return null;
  return { file: m[1], line: Math.max(1, Number(m[2])) };
}

/** Steps from the first call down to `index`, inclusive. */
export function callPath(steps: PlayStep[], index: number): PlayStep[] {
  const path: PlayStep[] = [];
  let i: number | null = index >= 0 && index < steps.length ? index : null;
  let guard = 0;
  while (i !== null && guard++ < steps.length) {
    path.unshift(steps[i]);
    i = steps[i].parent;
  }
  return path;
}

function isWithin(steps: PlayStep[], index: number, ancestor: number): boolean {
  let i: number | null = steps[index]?.parent ?? null;
  let guard = 0;
  while (i !== null && guard++ < steps.length) {
    if (i === ancestor) return true;
    i = steps[i].parent;
  }
  return false;
}

/**
 * The file and line the code view shows for a step: its own function, or for
 * a request the first handler that ran for it, or for a fetch/query the code
 * that made it. Before the first step it's the element that was clicked.
 */
export function codeFocus(steps: PlayStep[], index: number, it?: LiveInteraction | null): CodeFocus | null {
  const step = index >= 0 ? steps[index] : undefined;
  if (!step) return parseSrc(it?.target?.src);
  if (step.span.file) return { file: step.span.file, line: step.span.line ?? 1 };
  if (step.span.kind === "request") {
    // Steps are depth-first, so everything this request ran follows it directly.
    for (let j = index + 1; j < steps.length && isWithin(steps, j, index); j++) {
      const f = steps[j].span.file;
      if (f) return { file: f, line: steps[j].span.line ?? 1 };
    }
  }
  let p: number | null = step.parent;
  let guard = 0;
  while (p !== null && guard++ < steps.length) {
    const sp = steps[p].span;
    if (sp.file) return { file: sp.file, line: sp.line ?? 1 };
    p = steps[p].parent;
  }
  return parseSrc(it?.target?.src);
}

/** Files the interaction touches, in the order they're first used (the clicked element's file first). */
export function filesTouched(steps: PlayStep[], it?: LiveInteraction | null): string[] {
  const out: string[] = [];
  const add = (f?: string | null) => {
    if (f && !out.includes(f)) out.push(f);
  };
  add(parseSrc(it?.target?.src)?.file);
  for (const s of steps) add(s.span.file);
  return out;
}

/** First step that runs code in `file`, or -1 (e.g. only the clicked element lives there). */
export function firstStepIn(steps: PlayStep[], file: string): number {
  return steps.findIndex((s) => s.span.file === file);
}

/** "Resets in 6h 20m" style countdown. */
export function timeUntil(iso: string, now: number = Date.now()): string {
  const ms = Math.max(0, new Date(iso).getTime() - now);
  const totalMin = Math.ceil(ms / 60_000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/**
 * Labels for the replay picker. Actions that read the same ("GET /" three times)
 * get the time they happened, plus a number when they share the second, so every
 * entry can be told apart. Keyed by interaction id.
 */
export function pickerLabels(list: LiveInteraction[], timeOf: (ms: number) => string = clockTime): Map<string, string> {
  const items = list.map((it) => ({ it, label: interactionLabel(it) }));
  const uses = new Map<string, number>();
  for (const { label } of items) uses.set(label, (uses.get(label) ?? 0) + 1);
  const out = new Map<string, string>();
  const taken = new Map<string, number>();
  for (const { it, label } of [...items].sort((a, b) => a.it.start - b.it.start)) {
    if ((uses.get(label) ?? 0) < 2) {
      out.set(it.id, label);
      continue;
    }
    const stamped = it.start > 0 ? `${label} · ${timeOf(it.start)}` : label;
    const n = (taken.get(stamped) ?? 0) + 1;
    taken.set(stamped, n);
    out.set(it.id, n > 1 ? `${stamped} (${n})` : stamped);
  }
  return out;
}

/** 19:31:05 in the viewer's time zone. */
export function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
}
