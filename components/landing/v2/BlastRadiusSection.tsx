"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import SectionTag from "./SectionTag";

type Sample = {
  file: string;
  risk: "High" | "Medium" | "Low";
  count: number;
  depth: number;
  routes: string[];
  dependents: string[];
};

const SAMPLES: Sample[] = [
  {
    file: "lib/dependency-graph.ts",
    risk: "High",
    count: 31,
    depth: 3,
    routes: ["/analyze", "/api/analyze", "/api/pr-impact"],
    dependents: [
      "lib/ai/guide.ts",
      "lib/risk-radar.ts",
      "app/api/analyze/route.ts",
      "app/api/pr-impact/route.ts",
      "components/ArchitectureMap.tsx",
      "components/RiskDashboard.tsx",
    ],
  },
  {
    file: "lib/fetcher.ts",
    risk: "Medium",
    count: 12,
    depth: 2,
    routes: ["/api/analyze", "/api/webhooks/github"],
    dependents: [
      "lib/repo-parser.ts",
      "app/api/analyze/route.ts",
      "app/api/webhooks/github/route.ts",
      "app/api/action-sync/route.ts",
      "lib/analysis-cache.ts",
    ],
  },
  {
    file: "components/Header.tsx",
    risk: "Low",
    count: 9,
    depth: 2,
    routes: ["/ (every page)"],
    dependents: [
      "app/layout.tsx",
      "app/page.tsx",
      "app/analyze/page.tsx",
      "app/dashboard/page.tsx",
      "app/pricing/page.tsx",
    ],
  },
];

const RISK_CHIP: Record<Sample["risk"], string> = {
  High: "bg-signal-soft text-signal",
  Medium: "bg-paper-2 text-ink",
  Low: "bg-scrub-soft text-scrub",
};

export default function BlastRadiusSection() {
  const [selectedFile, setSelectedFile] = useState(SAMPLES[0].file);
  const sample = SAMPLES.find((s) => s.file === selectedFile) ?? SAMPLES[0];

  return (
    <section
      id="impact"
      className="scroll-mt-20 border-b border-rule py-20 sm:py-28"
    >
      <div className="mx-auto max-w-7xl px-5 sm:px-8">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <SectionTag figure="Fig. 04">PR impact</SectionTag>
            <h2 className="mt-5 max-w-2xl text-balance text-4xl font-bold tracking-[-0.025em] text-ink sm:text-5xl">
              Merge it — or see what it breaks first.
            </h2>
          </div>
          <p className="max-w-md text-pretty text-base leading-relaxed text-soft">
            Paste a pull request URL. PR Impact walks the import graph upward
            from every changed file and lists the pages and routes that could
            feel it.
          </p>
        </div>

        <div className="mt-12 grid gap-6 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-5">
            <div>
              <p className="font-atlas-mono text-[11px] uppercase tracking-[0.16em] text-soft">
                Pick the changed file
              </p>
              <div
                role="group"
                aria-label="Choose a changed file"
                className="mt-3 flex flex-col gap-2"
              >
                {SAMPLES.map((option) => {
                  const selected = option.file === selectedFile;
                  return (
                    <button
                      key={option.file}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setSelectedFile(option.file)}
                      className={`flex items-center justify-between gap-3 rounded-[4px] border px-4 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink ${
                        selected
                          ? "border-ink bg-ink text-paper"
                          : "border-rule bg-card text-ink hover:border-ink"
                      }`}
                    >
                      <span className="truncate font-atlas-mono text-sm">
                        {option.file}
                      </span>
                      <span
                        className={`shrink-0 font-atlas-mono text-[10.5px] uppercase tracking-[0.14em] ${
                          selected ? "text-paper/70" : "text-soft"
                        }`}
                      >
                        {option.risk} risk
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rounded-[4px] border border-rule bg-card p-5">
              <p className="text-sm leading-relaxed text-soft">
                In the GitHub App, the same report is posted as a single comment
                on the pull request and updated in place on every push — so
                reviewers see the blast radius without opening CodeAutopsy.
              </p>
              <Link
                href="/pr-scan"
                className="mt-4 inline-flex items-center gap-2 rounded-[4px] bg-ink px-4 py-2.5 text-sm font-semibold text-paper transition-colors hover:bg-ink-2"
              >
                Scan a real PR
                <ArrowRight className="size-4" aria-hidden />
              </Link>
            </div>
          </div>

          <div className="lg:col-span-7">
            <div className="overflow-hidden rounded-[6px] border-[1.5px] border-ink bg-card shadow-[8px_8px_0_0_var(--color-rule)]">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-ink px-5 py-3 font-atlas-mono text-[11px] uppercase tracking-[0.16em] text-paper">
                <span className="font-semibold">Example PR #42</span>
                <span className="text-paper/60">
                  Sidhant0707/codeautopsy
                </span>
              </div>

              <div className="p-5 sm:p-6" aria-live="polite">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="break-all font-atlas-mono text-sm font-semibold text-ink">
                    {sample.file}
                  </p>
                  <span
                    className={`rounded-[3px] px-2 py-0.5 font-atlas-mono text-[10.5px] uppercase tracking-[0.14em] ${RISK_CHIP[sample.risk]}`}
                  >
                    {sample.risk} risk
                  </span>
                </div>

                <dl className="mt-6 grid grid-cols-3 gap-4 border-y border-rule py-5">
                  <div>
                    <dt className="font-atlas-mono text-[10.5px] uppercase tracking-[0.14em] text-soft">
                      Files in blast radius
                    </dt>
                    <dd className="mt-1 text-4xl font-extrabold tracking-[-0.03em] text-ink sm:text-5xl">
                      {sample.count}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-atlas-mono text-[10.5px] uppercase tracking-[0.14em] text-soft">
                      Levels deep
                    </dt>
                    <dd className="mt-1 text-4xl font-extrabold tracking-[-0.03em] text-ink sm:text-5xl">
                      {sample.depth}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-atlas-mono text-[10.5px] uppercase tracking-[0.14em] text-soft">
                      Routes reached
                    </dt>
                    <dd className="mt-1 text-4xl font-extrabold tracking-[-0.03em] text-ink sm:text-5xl">
                      {sample.routes.length}
                    </dd>
                  </div>
                </dl>

                <div className="mt-5 grid gap-6 sm:grid-cols-2">
                  <div>
                    <p className="font-atlas-mono text-[11px] uppercase tracking-[0.16em] text-soft">
                      Imports it, up to 3 levels
                    </p>
                    <ul className="mt-3 flex flex-col gap-2">
                      {sample.dependents.map((dep, i) => (
                        <li
                          key={dep}
                          className="flex items-center gap-2 font-atlas-mono text-xs text-ink"
                        >
                          <span className="shrink-0 rounded-[2px] bg-paper-2 px-1.5 py-0.5 text-[10px] uppercase tracking-[0.1em] text-soft">
                            L{Math.min(i + 1, 3)}
                          </span>
                          <span className="truncate">{dep}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-3 font-atlas-mono text-[11px] text-soft">
                      + {Math.max(sample.count - sample.dependents.length, 0)}{" "}
                      more files
                    </p>
                  </div>

                  <div>
                    <p className="font-atlas-mono text-[11px] uppercase tracking-[0.16em] text-soft">
                      Pages &amp; routes reached
                    </p>
                    <ul className="mt-3 flex flex-wrap gap-2">
                      {sample.routes.map((route) => (
                        <li
                          key={route}
                          className="rounded-[3px] border border-rule px-2 py-1 font-atlas-mono text-xs text-ink"
                        >
                          {route}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-4 font-atlas-mono text-[11px] leading-relaxed text-soft">
                      Added lines are also scanned for secrets before merge.
                    </p>
                  </div>
                </div>
              </div>

              <div className="border-t border-rule px-5 py-3 font-atlas-mono text-[11px] uppercase tracking-[0.14em] text-soft">
                Example report — real results depend on the PR
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
