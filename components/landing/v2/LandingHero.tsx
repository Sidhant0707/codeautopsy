"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { AlertCircle, ArrowRight, Loader2 } from "lucide-react";
import { FaGithub } from "react-icons/fa";
import { getSystemTelemetry } from "@/app/actions/telemetry";
import SectionTag from "./SectionTag";
import SpecimenPlate from "./SpecimenPlate";
import RepoZipDrop from "./RepoZipDrop";

type Limits = { remaining: number; maxTokens: number };

const EXAMPLES = ["vercel/next.js", "facebook/react", "expressjs/express"];

async function fetchLimits(url: string): Promise<Limits> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Could not load limits");
  return res.json();
}

function parseRepoInput(raw: string): { url: string } | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: "Enter a GitHub repository URL or owner/repo." };
  }

  let candidate = trimmed;
  if (/^[\w.-]+\/[\w.-]+$/.test(trimmed)) {
    candidate = `https://github.com/${trimmed}`;
  }

  if (!candidate.startsWith("https://github.com/")) {
    return {
      error: "Use a GitHub URL like https://github.com/facebook/react",
    };
  }

  const parts = candidate
    .replace("https://github.com/", "")
    .replace(/\.git$/, "")
    .split("/")
    .filter(Boolean);

  if (parts.length < 2 || !parts[0] || !parts[1]) {
    return { error: "That URL is missing a repository name." };
  }

  return { url: `https://github.com/${parts[0]}/${parts[1]}` };
}

export default function LandingHero() {
  const [repoUrl, setRepoUrl] = useState("");
  const [repoError, setRepoError] = useState<string | null>(null);
  const [isNavigating, setIsNavigating] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const repoInputId = useId();
  const router = useRouter();

  const { data: limits, error: limitsError } = useSWR<Limits>(
    "/api/limits",
    fetchLimits,
    { revalidateOnFocus: false },
  );
  const remaining = limits ? limits.remaining : limitsError ? 3 : null;
  const maxLimit = limits ? limits.maxTokens : 3;

  const { data: telemetry } = useSWR("system-telemetry", getSystemTelemetry, {
    revalidateOnFocus: false,
  });
  const telemetryScans = telemetry?.totalScans ?? 0;
  const telemetryRate = telemetry?.successRate ?? 0;

  const handleAnalyze = () => {
    if (isNavigating) return;
    const parsed = parseRepoInput(repoUrl);
    if ("error" in parsed) {
      setRepoError(parsed.error);
      return;
    }
    setRepoError(null);
    setIsNavigating(true);
    router.push(`/analyze?repo=${encodeURIComponent(parsed.url)}`);
  };

  return (
    <section className="relative border-b border-rule">
      <div
        aria-hidden
        className="atlas-grid pointer-events-none absolute inset-0 opacity-70 [mask-image:linear-gradient(to_bottom,black,transparent_82%)]"
      />
      <div className="relative mx-auto grid max-w-7xl gap-12 px-5 pb-16 pt-12 sm:px-8 lg:grid-cols-[minmax(0,1.04fr)_minmax(0,0.96fr)] lg:items-start lg:gap-14 lg:pb-24 lg:pt-16">
        <div id="dissect" className="scroll-mt-28">
          <SectionTag figure="Fig. 01">Repository dissection</SectionTag>

          <h1 className="mt-6 text-balance text-[clamp(2.5rem,6.2vw,4.6rem)] font-extrabold leading-[0.95] tracking-[-0.035em] text-ink">
            <span className="text-signal">Dissect</span> any repo before you
            touch it.
          </h1>

          <p className="mt-6 max-w-xl text-pretty text-base leading-relaxed text-soft sm:text-lg">
            Paste a GitHub URL. CodeAutopsy maps every import, finds the fragile
            joints, explains the architecture in plain English, and shows the
            blast radius of your next pull request — in seconds.
          </p>

          <form
            className="mt-8 max-w-xl"
            onSubmit={(e) => {
              e.preventDefault();
              handleAnalyze();
            }}
          >
            <label
              htmlFor={repoInputId}
              className="font-atlas-mono text-[11px] uppercase tracking-[0.16em] text-soft"
            >
              GitHub repository
            </label>

            <div
              className={`mt-2 flex flex-col gap-2 rounded-[6px] border bg-card p-2 transition-colors sm:flex-row sm:items-center ${
                repoError ? "border-signal" : "border-ink/70"
              }`}
            >
              <div className="flex h-12 flex-1 items-center gap-2 px-2 sm:h-11">
                <FaGithub className="size-5 shrink-0 text-soft" aria-hidden />
                <input
                  ref={inputRef}
                  id={repoInputId}
                  type="text"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://github.com/facebook/react"
                  value={repoUrl}
                  onChange={(e) => {
                    setRepoUrl(e.target.value);
                    if (repoError) setRepoError(null);
                  }}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.nativeEvent.isComposing &&
                      e.keyCode !== 229
                    ) {
                      e.preventDefault();
                      handleAnalyze();
                    }
                  }}
                  disabled={isNavigating}
                  aria-invalid={repoError ? "true" : "false"}
                  aria-describedby={repoError ? `${repoInputId}-error` : undefined}
                  className="w-full min-w-0 bg-transparent font-atlas-mono text-sm text-ink outline-none placeholder:text-soft/70 disabled:opacity-60"
                />
              </div>
              <button
                type="submit"
                disabled={isNavigating}
                className="inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-[4px] bg-ink px-5 text-sm font-semibold text-paper transition-colors hover:bg-ink-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:cursor-wait disabled:opacity-70 sm:h-11"
              >
                {isNavigating ? (
                  <>
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                    Opening…
                  </>
                ) : (
                  <>
                    Dissect repo
                    <ArrowRight className="size-4" aria-hidden />
                  </>
                )}
              </button>
            </div>

            {repoError && (
              <p
                id={`${repoInputId}-error`}
                role="alert"
                className="mt-2 flex items-start gap-1.5 text-sm text-signal"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
                {repoError}
              </p>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-soft">
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className={`size-2 animate-[atlas-pulse_2.4s_ease-in-out_infinite] rounded-full ${
                    remaining === 0 ? "bg-signal" : "bg-scrub"
                  }`}
                />
                <span className="font-atlas-mono text-[11px] uppercase tracking-[0.14em]">
                  {remaining === null
                    ? "Checking daily quota…"
                    : remaining === 0
                      ? "Daily limit reached — sign in for more"
                      : `${remaining} of ${maxLimit} free analyses left today`}
                </span>
              </span>
              {telemetryScans > 0 && (
                <span className="font-atlas-mono text-[11px] uppercase tracking-[0.14em]">
                  {telemetryRate}% helpful · {telemetryScans} rated runs
                </span>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-soft">
              <span className="font-atlas-mono text-[11px] uppercase tracking-[0.14em]">
                Try
              </span>
              {EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  disabled={isNavigating}
                  onClick={() => {
                    setRepoUrl(`https://github.com/${ex}`);
                    setRepoError(null);
                    inputRef.current?.focus();
                  }}
                  className="rounded-[3px] border border-rule bg-paper px-2 py-1 font-atlas-mono text-xs text-ink transition-colors hover:border-ink hover:bg-card disabled:opacity-50"
                >
                  {ex}
                </button>
              ))}
            </div>

            <div className="mt-5">
              <RepoZipDrop />
            </div>
          </form>

          <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 font-atlas-mono text-[11px] uppercase tracking-[0.14em] text-soft">
            <li>No install</li>
            <li>Public repos free</li>
            <li>Private via GitHub App</li>
            <li>CLI + Action + badge</li>
          </ul>
        </div>

        <div className="lg:pt-4">
          <SpecimenPlate />
        </div>
      </div>
    </section>
  );
}
