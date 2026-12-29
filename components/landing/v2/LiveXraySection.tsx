import Link from "next/link";
import { ArrowRight, CornerDownRight } from "lucide-react";
import SectionTag from "./SectionTag";

const CALL_PATH = [
  {
    tag: "Component",
    file: "components/AddTodo.tsx",
    detail: "onClick()",
    active: true,
  },
  {
    tag: "Function",
    file: "lib/todos.ts",
    detail: 'addTodo("milk", false)',
    active: false,
  },
  {
    tag: "Request",
    file: "POST /api/todos",
    detail: "{ title: \"milk\" }",
    active: false,
  },
  {
    tag: "Route",
    file: "app/api/todos/route.ts",
    detail: "handler()",
    active: false,
  },
  {
    tag: "Query",
    file: "INSERT INTO todos",
    detail: "1 row",
    active: false,
  },
];

const NOTES = [
  "Boots the repo in a private cloud sandbox — Next.js, Vite, Nuxt, Astro, CRA and Node servers, JS or TS.",
  "Every click is replayed through the component, handler, request, route and query, with real arguments and return values.",
  "Switch on Inspect and hover any element to see exactly which file rendered it.",
];

export default function LiveXraySection() {
  return (
    <section
      id="live"
      className="scroll-mt-20 border-b border-rule bg-paper-2 py-20 sm:py-28"
    >
      <div className="mx-auto grid max-w-7xl items-center gap-12 px-5 sm:px-8 lg:grid-cols-2 lg:gap-16">
        <div className="order-2 lg:order-1">
          <div className="overflow-hidden rounded-[6px] border-[1.5px] border-ink bg-card shadow-[8px_8px_0_0_var(--color-rule)]">
            <div className="flex items-center justify-between gap-3 border-b border-rule bg-ink px-5 py-3 font-atlas-mono text-[11px] uppercase tracking-[0.16em] text-paper">
              <span className="font-semibold">Live X-ray — replay</span>
              <span className="text-paper/60">click #03</span>
            </div>

            <div className="flex flex-col p-5 sm:p-6">
              {CALL_PATH.map((step, i) => (
                <div key={step.file}>
                  <div
                    className={`rounded-[4px] border px-4 py-3 ${
                      step.active
                        ? "border-signal bg-signal-soft"
                        : "border-rule bg-paper"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="truncate font-atlas-mono text-xs font-semibold text-ink sm:text-sm">
                        {step.file}
                      </span>
                      <span
                        className={`shrink-0 font-atlas-mono text-[10.5px] uppercase tracking-[0.14em] ${
                          step.active ? "text-signal" : "text-soft"
                        }`}
                      >
                        {step.tag}
                      </span>
                    </div>
                    <p className="mt-1 break-all font-atlas-mono text-xs text-soft">
                      {step.detail}
                    </p>
                  </div>
                  {i < CALL_PATH.length - 1 && (
                    <div aria-hidden className="flex h-5 items-center pl-5">
                      <span className="h-full w-px bg-rule" />
                    </div>
                  )}
                </div>
              ))}
            </div>

            <p className="border-t border-rule px-5 py-3 font-atlas-mono text-[11px] leading-relaxed text-soft">
              Each hop carries the real arguments and return values recorded
              during the run.
            </p>
          </div>
        </div>

        <div className="order-1 lg:order-2">
          <SectionTag figure="Fig. 05">Live X-ray</SectionTag>
          <h2 className="mt-5 text-balance text-4xl font-bold tracking-[-0.025em] text-ink sm:text-5xl">
            Click a button. Watch the call move.
          </h2>
          <p className="mt-5 max-w-lg text-pretty text-base leading-relaxed text-soft">
            Reading a stack trace tells you where the code went down. Watching a
            live run tells you how it got there. CodeAutopsy opens a sandboxed
            copy of the app inside the report and traces every click through the
            actual files.
          </p>

          <ul className="mt-7 flex flex-col gap-4">
            {NOTES.map((note) => (
              <li key={note} className="flex items-start gap-2.5 text-sm leading-relaxed text-ink">
                <CornerDownRight
                  className="mt-0.5 size-4 shrink-0 text-signal"
                  aria-hidden
                />
                <span>{note}</span>
              </li>
            ))}
          </ul>

          <div className="mt-8 flex flex-wrap items-center gap-4">
            <Link
              href="#dissect"
              className="inline-flex items-center gap-2 rounded-[4px] bg-ink px-5 py-3 text-sm font-semibold text-paper transition-colors hover:bg-ink-2"
            >
              Run a repo
              <ArrowRight className="size-4" aria-hidden />
            </Link>
            <p className="font-atlas-mono text-[11px] uppercase tracking-[0.14em] text-soft">
              No account? A recorded demo plays inside every analysis.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
