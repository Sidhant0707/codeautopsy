import {
  Activity,
  BookOpenText,
  GitPullRequest,
  Network,
  Radar,
  Stethoscope,
} from "lucide-react";
import SectionTag from "./SectionTag";

const CAPABILITIES = [
  {
    icon: Network,
    title: "Blueprint map",
    text: "Three views of the same graph: dependency flow, folder tree, and a size treemap. Scroll to zoom, click a risk item to light it up.",
  },
  {
    icon: BookOpenText,
    title: "Plain-English guide",
    text: "What the project does, its entry points, how the key files relate, and where to start reading — exported as Markdown.",
  },
  {
    icon: Radar,
    title: "Risk radar",
    text: "Articulation points, bridge edges, import cycles, and orphaned code, ranked by severity with the graph algorithm behind each.",
  },
  {
    icon: GitPullRequest,
    title: "PR impact",
    text: "Imports up to three levels up from a pull request, the pages and API routes they reach, and secrets in the added lines.",
  },
  {
    icon: Activity,
    title: "Live X-ray",
    text: "Boot a supported app in a private sandbox and replay each click as a 3D path through the real files.",
  },
  {
    icon: Stethoscope,
    title: "Repo chat + Code Doctor",
    text: "Ask where auth is handled, or paste a stack trace and get the suspect files, the import path, and a likely cause.",
  },
];

const REPORT_ROWS: { label: string; value: string; tone?: "scrub" }[] = [
  { label: "Articulation points", value: "4 files split the graph" },
  { label: "Import cycles", value: "2 — found by Tarjan SCC" },
  { label: "Orphaned files", value: "17 nothing imports" },
  { label: "Deepest import chain", value: "9 hops, route to util" },
  { label: "PageRank hotspot", value: "lib/dependency-graph.ts" },
  { label: "Secrets in PR diff", value: "0 found", tone: "scrub" },
];

export default function FindingsSection() {
  return (
    <section
      id="findings"
      className="scroll-mt-20 border-b border-rule py-20 sm:py-28"
    >
      <div className="mx-auto max-w-7xl px-5 sm:px-8">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <SectionTag figure="Fig. 02">What the report finds</SectionTag>
            <h2 className="mt-5 max-w-2xl text-balance text-4xl font-bold tracking-[-0.025em] text-ink sm:text-5xl">
              One pass, six answers.
            </h2>
          </div>
          <p className="max-w-md text-pretty text-base leading-relaxed text-soft">
            Onboarding, review, refactor, hiring screen — the same report
            answers the questions you would normally burn a day clicking
            through files to ask.
          </p>
        </div>

        <div className="mt-12 grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <div className="overflow-hidden rounded-[6px] border-[1.5px] border-ink bg-card shadow-[8px_8px_0_0_var(--color-rule)]">
              <div className="flex items-center justify-between gap-3 bg-ink px-5 py-3 font-atlas-mono text-[11px] uppercase tracking-[0.16em] text-paper">
                <span className="font-semibold">Pathology report</span>
                <span className="text-paper/60">Sample · codeautopsy</span>
              </div>

              <div className="p-5 sm:p-6">
                <div className="flex items-end justify-between gap-4">
                  <div>
                    <div className="font-atlas-mono text-[11px] uppercase tracking-[0.16em] text-soft">
                      Structural health
                    </div>
                    <div className="mt-1 flex items-baseline gap-1 text-ink">
                      <span className="text-6xl font-extrabold leading-none tracking-[-0.04em]">
                        84
                      </span>
                      <span className="font-atlas-mono text-lg text-soft">
                        /100
                      </span>
                    </div>
                  </div>
                  <span className="rounded-[3px] bg-ink px-2.5 py-1 font-atlas-mono text-[11px] uppercase tracking-[0.14em] text-paper">
                    Grade B+
                  </span>
                </div>

                <dl className="mt-6 border-t border-rule">
                  {REPORT_ROWS.map((row) => (
                    <div
                      key={row.label}
                      className="flex items-baseline justify-between gap-4 border-b border-rule py-3 last:border-b-0"
                    >
                      <dt className="font-atlas-mono text-[11px] uppercase tracking-[0.14em] text-soft">
                        {row.label}
                      </dt>
                      <dd
                        className={`text-right text-sm font-semibold ${
                          row.tone === "scrub" ? "text-scrub" : "text-ink"
                        }`}
                      >
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>

                <p className="mt-5 font-atlas-mono text-[11px] leading-relaxed text-soft">
                  Sample values. Real numbers come from the repo you paste.
                </p>
              </div>
            </div>
          </div>

          <div className="lg:col-span-7">
            <div className="grid gap-px overflow-hidden rounded-[6px] border border-rule bg-rule sm:grid-cols-2">
              {CAPABILITIES.map((cap) => (
                <article
                  key={cap.title}
                  className="flex flex-col gap-3 bg-paper p-5 transition-colors hover:bg-card sm:p-6"
                >
                  <cap.icon className="size-5 text-ink" aria-hidden />
                  <h3 className="text-lg font-bold tracking-[-0.01em] text-ink">
                    {cap.title}
                  </h3>
                  <p className="text-sm leading-relaxed text-soft">
                    {cap.text}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
