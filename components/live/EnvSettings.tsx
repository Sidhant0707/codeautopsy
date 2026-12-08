"use client";
// components/live/EnvSettings.tsx
// Settings (environment variables) for a Live X-ray run. Repos are run without
// their owner's secrets, so apps that need API keys stop where they read them.
// This shows which settings the code reads, which ones the running app asked for
// without a value, and lets people give values for this one sandbox.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ClipboardPaste,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  groupEnv,
  isPublicName,
  isSettable,
  parseDotenv,
  type EnvRow,
} from "@/lib/live/env";
import { getEnvValues, sendEnv } from "@/lib/live/store";
import type { LiveEnvRead, LiveEnvStatus, LiveStage } from "@/lib/live/types";

function namesList(names: string[], max = 3): string {
  const shown = names.slice(0, max).join(", ");
  return names.length > max ? `${shown} and ${names.length - max} more` : shown;
}

// ── Top-bar button ──────────────────────────────────────────────────────────

export function EnvButton({
  needed,
  onOpen,
}: {
  needed: number;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      title="App settings (environment variables)"
      aria-label={needed ? `App settings: ${needed} missing` : "App settings"}
      className="relative flex flex-shrink-0 items-center gap-1.5 rounded-md bg-white/5 px-2 py-1.5 text-xs text-slate-200 ring-1 ring-white/10 transition-colors hover:bg-white/10"
    >
      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="hidden sm:inline">Settings</span>
      {needed > 0 && (
        <span
          className="rounded-full bg-amber-400 px-1.5 font-mono text-[10px] font-semibold leading-4 text-black"
          aria-hidden="true"
        >
          {needed}
        </span>
      )}
    </button>
  );
}

// ── Banner above the running app ────────────────────────────────────────────

export function EnvBanner({
  status,
  reads,
  onOpen,
}: {
  status?: LiveEnvStatus;
  reads: LiveEnvRead[];
  onOpen: () => void;
}) {
  const needed = useMemo(
    () => groupEnv(status, reads).needed.map((r) => r.name),
    [status, reads],
  );
  const [dismissed, setDismissed] = useState("");
  const key = needed.join(",");
  if (!needed.length || dismissed === key) return null;
  return (
    <div
      role="status"
      className="flex flex-shrink-0 items-start gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-50"
    >
      <AlertTriangle
        className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-amber-300"
        aria-hidden="true"
      />
      <p className="min-w-0 flex-1 leading-relaxed">
        This app read{" "}
        {needed.length === 1 ? "a setting" : `${needed.length} settings`} with
        no value here:{" "}
        <span className="break-words font-mono text-white">
          {namesList(needed)}
        </span>
        . Live X-ray runs your repo without your secrets, so it may stop at that
        point.
      </p>
      <button
        type="button"
        onClick={onOpen}
        className="flex-shrink-0 rounded-md bg-amber-400 px-2 py-1 font-semibold text-black transition-colors hover:bg-amber-300"
      >
        Add settings
      </button>
      <button
        type="button"
        onClick={() => setDismissed(key)}
        className="flex-shrink-0 rounded p-1 text-amber-200 hover:bg-white/10"
        aria-label="Dismiss"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

// ── Card on the build screen ────────────────────────────────────────────────

export function EnvBuildCard({
  status,
  reads,
  stage,
  onOpen,
}: {
  status?: LiveEnvStatus;
  reads: LiveEnvRead[];
  stage: LiveStage;
  onOpen: () => void;
}) {
  const groups = useMemo(() => groupEnv(status, reads), [status, reads]);
  if (!status) return null;
  const failed = stage === "failed";
  const empty = [...groups.needed, ...groups.other];
  if (!failed && !empty.length) return null;
  if (failed && !status.canRestart) return null;
  let text: string;
  if (failed && groups.needed.length) {
    text = `It read ${namesList(groups.needed.map((r) => r.name))} with no value here. Add the settings and the app restarts in this same sandbox, without using another run.`;
  } else if (failed) {
    text = empty.length
      ? `If it needs settings (the code reads ${empty.length} without a real value here), add them and the app restarts in this same sandbox, without using another run.`
      : "If it needs settings, add them and the app restarts in this same sandbox, without using another run.";
  } else {
    text = `The code reads ${empty.length === 1 ? "a setting" : `${empty.length} settings`} with no real value here (${namesList(
      empty.map((r) => r.name),
    )}). Add them now and they're used when the app starts.`;
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-violet-400/25 bg-violet-500/10 p-3 text-xs text-violet-50 sm:flex-row sm:items-center">
      <KeyRound
        className="hidden h-4 w-4 flex-shrink-0 text-violet-300 sm:block"
        aria-hidden="true"
      />
      <p className="min-w-0 flex-1 leading-relaxed">{text}</p>
      <button
        type="button"
        onClick={onOpen}
        className="flex-shrink-0 self-start rounded-md bg-violet-500 px-3 py-1.5 font-semibold text-white transition-colors hover:bg-violet-400 sm:self-auto"
      >
        Add settings
      </button>
    </div>
  );
}

// ── The settings panel ──────────────────────────────────────────────────────

const SOURCE_LABEL: Record<EnvRow["status"], string> = {
  missing: "No value",
  example: "Placeholder from the example file",
  repo: "Set by the repo's .env file",
  provided: "Your value",
};

function Row({
  row,
  value,
  onChange,
}: {
  row: EnvRow;
  value: string;
  onChange: (v: string) => void;
}) {
  const [show, setShow] = useState(false);
  const id = `env-${row.name}`;
  const where = row.read
    ? `Read at ${row.read.file}:${row.read.line}`
    : row.uses[0]
      ? `Read at ${row.uses.join(", ")}`
      : "";
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <label
          htmlFor={id}
          className="min-w-0 break-all font-mono text-xs text-white"
        >
          {row.name}
        </label>
        {row.public && (
          <span
            className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-200"
            title="The framework puts this value in the page sent to browsers."
          >
            Sent to the browser
          </span>
        )}
        <span
          className={`text-[10px] ${row.status === "missing" ? "text-amber-300" : "text-slate-500"}`}
        >
          {SOURCE_LABEL[row.status]}
        </span>
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <input
          id={id}
          type={show ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={
            row.status === "repo" ? "Keep the repo's value" : "Paste a value"
          }
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          data-1p-ignore
          data-lpignore="true"
          className="min-w-0 flex-1 rounded-md border border-white/10 bg-black/40 px-2 py-1.5 font-mono text-xs text-white placeholder:text-slate-600 focus:border-violet-400/60 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          className="flex-shrink-0 rounded-md p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          aria-label={show ? `Hide ${row.name}` : `Show ${row.name}`}
        >
          {show ? (
            <EyeOff className="h-3.5 w-3.5" />
          ) : (
            <Eye className="h-3.5 w-3.5" />
          )}
        </button>
      </div>
      {where && (
        <p
          className="mt-1 truncate font-mono text-[10px] text-slate-500"
          title={where}
        >
          {where}
        </p>
      )}
    </div>
  );
}

function Section({
  title,
  hint,
  rows,
  values,
  onChange,
  limit,
}: {
  title: string;
  hint?: string;
  rows: EnvRow[];
  values: Record<string, string>;
  onChange: (name: string, v: string) => void;
  limit?: number;
}) {
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  const shown = limit && !all ? rows.slice(0, limit) : rows;
  return (
    <section className="space-y-2">
      <div>
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          {title}{" "}
          <span className="font-mono text-slate-600">{rows.length}</span>
        </h3>
        {hint && <p className="mt-0.5 text-[11px] text-slate-500">{hint}</p>}
      </div>
      {shown.map((r) => (
        <Row
          key={r.name}
          row={r}
          value={values[r.name] ?? ""}
          onChange={(v) => onChange(r.name, v)}
        />
      ))}
      {shown.length < rows.length && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="text-xs text-violet-300 hover:text-violet-200"
        >
          Show {rows.length - shown.length} more
        </button>
      )}
    </section>
  );
}

interface SheetProps {
  onClose: () => void;
  status?: LiveEnvStatus;
  reads: LiveEnvRead[];
  stage: LiveStage | undefined;
}

/** Mounted only while open, so each opening starts from the values already given. */
export function EnvSheet({ open, ...props }: SheetProps & { open: boolean }) {
  return open ? <EnvDialog {...props} /> : null;
}

function EnvDialog({ onClose, status, reads, stage }: SheetProps) {
  const [values, setValues] = useState<Record<string, string>>(() => getEnvValues());
  const [extra, setExtra] = useState<string[]>(() => Object.keys(getEnvValues()));
  const [paste, setPaste] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteNote, setPasteNote] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  // The parent re-renders often (timers, incoming events); keep the form from resetting.
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    panel.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const groups = useMemo(() => {
    const g = groupEnv(status, reads);
    // Names added by hand or from a pasted file that the code scan didn't list.
    const known = new Set(
      [...g.needed, ...g.other, ...g.set].map((r) => r.name),
    );
    for (const name of extra) {
      if (!known.has(name))
        g.other.push({
          name,
          status: "missing",
          uses: [],
          public: isPublicName(name),
        });
    }
    return g;
  }, [status, reads, extra]);

  const filled = Object.values(values).filter(Boolean).length;
  const canRestart = !!status?.canRestart;
  const buildFailed = stage === "failed" && !canRestart;
  const setValue = (name: string, v: string) =>
    setValues((s) => ({ ...s, [name]: v }));

  function fillFromPaste() {
    const parsed = parseDotenv(paste);
    const names = Object.keys(parsed).filter(isSettable);
    const skipped = Object.keys(parsed).length - names.length;
    if (!names.length) {
      setPasteNote("No NAME=value lines found.");
      return;
    }
    setValues((s) => {
      const next = { ...s };
      for (const n of names) next[n] = parsed[n];
      return next;
    });
    setExtra((x) => Array.from(new Set([...x, ...names])));
    setPaste("");
    setPasteOpen(false);
    setPasteNote(
      `Filled ${names.length} ${names.length === 1 ? "setting" : "settings"}${skipped ? ` (${skipped} that the sandbox sets itself were left out)` : ""}.`,
    );
  }

  function addName() {
    const name = newName.trim();
    if (!isSettable(name)) {
      setError(
        `"${name}" can't be used: use letters, digits and _, and not a name the sandbox sets itself (like PORT or NODE_ENV).`,
      );
      return;
    }
    setError(null);
    setExtra((x) => (x.includes(name) ? x : [...x, name]));
    setNewName("");
  }

  async function submit() {
    setSaving(true);
    setError(null);
    const r = await sendEnv(values);
    setSaving(false);
    if (r.ok) onClose();
    else setError(r.error);
  }

  const primaryLabel = canRestart
    ? filled
      ? "Restart the app with these"
      : "Restart the app"
    : "Use when the app starts";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="env-title"
        className="flex max-h-[92dvh] w-full flex-col rounded-t-2xl border border-white/10 bg-[#111118] shadow-2xl shadow-black/60 outline-none sm:max-h-[85vh] sm:max-w-xl sm:rounded-2xl"
      >
        <div className="flex flex-shrink-0 items-start gap-3 border-b border-white/10 px-4 py-3">
          <KeyRound
            className="mt-0.5 h-4 w-4 flex-shrink-0 text-violet-300"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <h2 id="env-title" className="text-sm font-semibold text-white">
              App settings
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              The environment variables your code reads. Your repo runs here
              without your secrets.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex-shrink-0 rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-white"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
          <div className="flex gap-2 rounded-lg border border-emerald-400/20 bg-emerald-500/5 p-2.5 text-[11px] leading-relaxed text-emerald-50">
            <ShieldCheck
              className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-emerald-300"
              aria-hidden="true"
            />
            <p>
              Values go straight from your browser to this sandbox. CodeAutopsy
              doesn&apos;t store them, they&apos;re hidden in logs, replays and
              downloads, and they&apos;re deleted when the sandbox stops. Use
              test or development keys where you can.
            </p>
          </div>

          <div>
            {pasteOpen ? (
              <div className="space-y-2">
                <textarea
                  value={paste}
                  onChange={(e) => setPaste(e.target.value)}
                  rows={5}
                  placeholder={
                    "NEXT_PUBLIC_SUPABASE_URL=https://…\nNEXT_PUBLIC_SUPABASE_ANON_KEY=…"
                  }
                  spellCheck={false}
                  autoComplete="off"
                  data-1p-ignore
                  data-lpignore="true"
                  aria-label="Paste the contents of a .env file"
                  className="w-full rounded-md border border-white/10 bg-black/40 p-2 font-mono text-xs text-white placeholder:text-slate-600 focus:border-violet-400/60 focus:outline-none"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={fillFromPaste}
                    disabled={!paste.trim()}
                    className="rounded-md bg-white/10 px-3 py-1.5 text-xs text-white hover:bg-white/15 disabled:opacity-40"
                  >
                    Fill in
                  </button>
                  <button
                    type="button"
                    onClick={() => setPasteOpen(false)}
                    className="rounded-md px-3 py-1.5 text-xs text-slate-400 hover:text-white"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setPasteOpen(true)}
                className="flex items-center gap-1.5 text-xs text-violet-300 hover:text-violet-200"
              >
                <ClipboardPaste className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                Paste a .env file to fill these in
              </button>
            )}
            {pasteNote && (
              <p className="mt-1.5 text-[11px] text-slate-400">{pasteNote}</p>
            )}
          </div>

          <Section
            title="Read with no value"
            hint="The running app asked for these and got nothing, which is usually why it stopped."
            rows={groups.needed}
            values={values}
            onChange={setValue}
          />
          <Section
            title={
              groups.needed.length
                ? "Also read by the code"
                : "Read by the code"
            }
            hint="Found in the source. Fill in the ones the part you want to try needs."
            rows={groups.other}
            values={values}
            onChange={setValue}
            limit={8}
          />
          <Section
            title="Already set"
            rows={groups.set}
            values={values}
            onChange={setValue}
            limit={6}
          />
          {!groups.needed.length &&
            !groups.other.length &&
            !groups.set.length && (
              <p className="text-xs text-slate-400">
                No settings found in the code yet. You can still add one by
                name.
              </p>
            )}

          <div className="flex gap-1.5">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value.replace(/\s/g, ""))}
              onKeyDown={(e) => e.key === "Enter" && newName && addName()}
              placeholder="ANOTHER_SETTING"
              aria-label="Name of another setting"
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 rounded-md border border-white/10 bg-black/40 px-2 py-1.5 font-mono text-xs text-white placeholder:text-slate-600 focus:border-violet-400/60 focus:outline-none"
            />
            <button
              type="button"
              onClick={addName}
              disabled={!newName}
              className="flex flex-shrink-0 items-center gap-1 rounded-md bg-white/10 px-2.5 py-1.5 text-xs text-white hover:bg-white/15 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add
            </button>
          </div>
        </div>

        <div className="flex-shrink-0 space-y-2 border-t border-white/10 px-4 py-3">
          {error && (
            <p role="alert" className="text-xs text-red-300">
              {error}
            </p>
          )}
          {buildFailed && (
            <p className="text-xs text-amber-200">
              The app couldn&apos;t be built, so settings can&apos;t be applied
              in this sandbox. Start a new run to use them.
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {/* Phones: the note gets its own line above the buttons. */}
            <span className="min-w-0 basis-full text-[11px] text-slate-500 sm:flex-1 sm:basis-auto">
              {filled
                ? `${filled} ${filled === 1 ? "value" : "values"} filled in`
                : "Nothing filled in yet"}
              {canRestart ? " · restarting doesn't use another run" : ""}
            </span>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={saving || buildFailed}
              className="flex items-center gap-1.5 rounded-md bg-violet-500 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-violet-400 disabled:opacity-50"
            >
              {saving && (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
              )}
              {primaryLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
