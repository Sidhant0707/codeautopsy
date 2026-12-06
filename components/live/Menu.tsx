"use client";
// components/live/Menu.tsx
// Small popover menu (button + panel) for Live X-ray's toolbars.

import { useEffect, useRef, useState, type ReactNode } from "react";

interface MenuProps {
  /** Accessible name and tooltip of the trigger. */
  title: string;
  trigger: ReactNode;
  /** Open above the button (for toolbars at the bottom of a pane). */
  up?: boolean;
  align?: "left" | "right";
  triggerClassName?: string;
  children: (close: () => void) => ReactNode;
}

export default function Menu({ title, trigger, up, align = "right", triggerClassName, children }: MenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={title}
        title={title}
        onClick={() => setOpen((o) => !o)}
        className={
          triggerClassName ??
          "flex items-center gap-1 rounded-md px-2 py-1.5 text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
        }
      >
        {trigger}
      </button>
      {open && (
        <div
          role="menu"
          className={`absolute z-40 w-60 rounded-lg border border-white/10 bg-[#16161d] p-1.5 shadow-2xl shadow-black/60 ${
            up ? "bottom-full mb-2" : "top-full mt-2"
          } ${align === "right" ? "right-0" : "left-0"}`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ icon, label, onSelect }: { icon?: ReactNode; label: string; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs text-slate-200 hover:bg-white/10"
    >
      {icon}
      {label}
    </button>
  );
}

export function MenuToggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-white/10"
    >
      <span
        className={`mt-0.5 flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center rounded border ${
          checked ? "border-violet-400 bg-violet-500" : "border-white/30"
        }`}
        aria-hidden="true"
      >
        {checked && <span className="h-1.5 w-1.5 rounded-sm bg-white" />}
      </span>
      <span className="min-w-0">
        <span className="block text-xs text-slate-200">{label}</span>
        {hint && <span className="block text-[11px] leading-snug text-slate-500">{hint}</span>}
      </span>
    </button>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pb-1 pt-2 font-mono text-[10px] uppercase tracking-widest text-slate-500">{children}</div>;
}
