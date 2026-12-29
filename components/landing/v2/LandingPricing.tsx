import Link from "next/link";
import { Check } from "lucide-react";
import SectionTag from "./SectionTag";

const PLANS = [
  {
    name: "Intern",
    price: "$0",
    period: "/ forever",
    description: "For learning, scouting, and lightweight repo analysis.",
    features: [
      "5 analyses a day (3 without signing in)",
      "GPT-OSS models on Groq",
      "Full-repo architecture maps",
      "Risk radar + PR impact scans",
    ],
    cta: "Run a free autopsy",
    href: "#dissect",
    featured: false,
    badge: null as string | null,
    available: true,
  },
  {
    name: "Specialist",
    price: "$2",
    period: "/ month",
    description: "For engineers who use CodeAutopsy in daily work.",
    features: [
      "100 analyses a day",
      "Private repositories via GitHub App",
      "Advanced model routing",
      "Markdown exports + larger repo chat",
    ],
    cta: "Upgrade to Specialist",
    href: "/pricing",
    featured: true,
    badge: "Early access",
    available: true,
  },
  {
    name: "Chief Surgeon",
    price: "Custom",
    period: "/ team",
    description: "For teams with deeper security and workflow needs.",
    features: [
      "Unlimited analysis",
      "Team collaboration",
      "Custom AI models",
      "Workflow integrations",
    ],
    cta: "Join the waitlist",
    href: "/contact",
    featured: false,
    badge: "Coming soon",
    available: false,
  },
];

export default function LandingPricing() {
  return (
    <section
      id="pricing"
      className="scroll-mt-20 border-b border-rule py-20 sm:py-28"
    >
      <div className="mx-auto max-w-7xl px-5 sm:px-8">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <SectionTag figure="Fig. 06">Pricing</SectionTag>
            <h2 className="mt-5 max-w-2xl text-balance text-4xl font-bold tracking-[-0.025em] text-ink sm:text-5xl">
              Start free. Scale when your repos do.
            </h2>
          </div>
          <p className="max-w-md text-pretty text-base leading-relaxed text-soft">
            No card for the free tier. One plan for daily use, and a team tier
            still on the operating table.
          </p>
        </div>

        <div className="mt-12 grid items-stretch gap-6 lg:grid-cols-3">
          {PLANS.map((plan) => (
            <article
              key={plan.name}
              className={`flex flex-col rounded-[6px] border-[1.5px] p-6 sm:p-7 ${
                plan.featured
                  ? "border-ink bg-ink text-paper shadow-[8px_8px_0_0_var(--color-rule)]"
                  : "border-ink/25 bg-card text-ink"
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-xl font-bold tracking-[-0.01em]">
                  {plan.name}
                </h3>
                {plan.badge && (
                  <span
                    className={`rounded-[3px] px-2 py-0.5 font-atlas-mono text-[10.5px] uppercase tracking-[0.14em] ${
                      plan.featured
                        ? "bg-signal text-paper"
                        : "bg-paper-2 text-soft"
                    }`}
                  >
                    {plan.badge}
                  </span>
                )}
              </div>

              <p
                className={`mt-2 min-h-12 text-sm leading-relaxed ${
                  plan.featured ? "text-paper/70" : "text-soft"
                }`}
              >
                {plan.description}
              </p>

              <div className="mt-6 flex items-baseline gap-1.5">
                <span className="text-5xl font-extrabold tracking-[-0.04em]">
                  {plan.price}
                </span>
                <span
                  className={`font-atlas-mono text-xs uppercase tracking-[0.14em] ${
                    plan.featured ? "text-paper/60" : "text-soft"
                  }`}
                >
                  {plan.period}
                </span>
              </div>

              <ul
                className={`mt-7 flex flex-1 flex-col gap-3 border-t pt-6 text-sm ${
                  plan.featured
                    ? "border-paper/15 text-paper/85"
                    : "border-rule text-ink"
                }`}
              >
                {plan.features.map((feature) => (
                  <li key={feature} className="flex items-start gap-2.5">
                    <Check
                      className={`mt-0.5 size-4 shrink-0 ${
                        plan.featured ? "text-signal" : "text-scrub"
                      }`}
                      aria-hidden
                    />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>

              <Link
                href={plan.href}
                className={`mt-8 inline-flex items-center justify-center rounded-[4px] px-4 py-3 text-sm font-semibold transition-colors ${
                  plan.featured
                    ? "bg-paper text-ink hover:bg-paper-2"
                    : plan.available
                      ? "bg-ink text-paper hover:bg-ink-2"
                      : "border border-ink/30 text-ink hover:border-ink hover:bg-paper"
                }`}
              >
                {plan.cta}
              </Link>
            </article>
          ))}
        </div>

        <p className="mt-6 font-atlas-mono text-[11px] uppercase leading-relaxed tracking-[0.14em] text-soft">
          Daily limits: 3 analyses signed out · 5 signed in · 100 on Specialist.
          Re-checking the same repo on the same day does not count again.
        </p>
      </div>
    </section>
  );
}
