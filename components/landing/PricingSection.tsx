"use client";

import { m } from "framer-motion";
import { CreditCard, Lock, Search, Check, ArrowRight } from "lucide-react";
import Link from "next/link";
import {
  SectionHeader,
  stagger,
  fadeUp,
} from "@/components/ui/landing-widgets";
import { pricingPlans } from "@/lib/constants/landing";

export default function PricingSection() {
  return (
    <section
      id="pricing"
      className="py-24 sm:py-32 px-4 sm:px-6 bg-[#050505] border-y border-white/[0.06] relative z-10 scroll-mt-28"
    >
      <div className="max-w-7xl mx-auto">
        <SectionHeader
          eyebrow="Pricing"
          title="Start free. Scale when your repos do."
          description="Analyze public repositories and local ZIPs for free. Upgrade to Specialist for private repositories via GitHub App, PR Impact, and deeper stability insights."
          icon={CreditCard}
        />

        <m.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, margin: "-10%" }}
          variants={stagger}
          className="grid grid-cols-1 lg:grid-cols-3 gap-6 sm:gap-8 max-w-md lg:max-w-none mx-auto"
        >
          {pricingPlans.map((plan) => (
            <m.div
              key={plan.name}
              variants={fadeUp}
              className={`p-6 sm:p-10 rounded-xl flex flex-col relative transition-colors bg-[#070808] border ${
                plan.isPrimary
                  ? "border-[#d5e65b]/45 shadow-[0_18px_50px_rgba(0,0,0,0.65)] lg:scale-[1.03] z-10"
                  : "border-white/[0.08]"
              }`}
            >
              {plan.status === "coming-soon" && (
                <>
                  <div className="absolute inset-0 rounded-xl bg-gradient-to-t from-[#000000]/95 via-[#000000]/80 to-transparent z-20 flex flex-col items-center justify-end pb-10 sm:pb-12 pointer-events-none">
                    <div className="flex items-center gap-2 text-[#b5b6b0] text-xs uppercase tracking-widest bg-[#0d0e0e] px-5 py-2.5 rounded-md border border-white/10 [font-family:var(--font-archive-mono),var(--font-mono),monospace]">
                      <Lock className="w-3.5 h-3.5" /> Locked
                    </div>
                  </div>
                  <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 bg-[#0d0e0e] border border-white/12 text-[#f2f1ed] px-3 py-1 rounded-md text-[10px] font-bold uppercase tracking-widest z-30 whitespace-nowrap [font-family:var(--font-archive-mono),var(--font-mono),monospace]">
                    {plan.badge}
                  </div>
                </>
              )}

              <div className="mb-6 sm:mb-8 relative z-10 pr-4">
                <h3
                  className={`text-xl font-bold mb-2 tracking-[-0.015em] ${
                    plan.status === "coming-soon"
                      ? "text-[#8d8f89] italic"
                      : "text-[#f2f1ed]"
                  }`}
                >
                  {plan.name}
                </h3>
                <p className="min-h-12 text-sm leading-6 text-[#b5b6b0]">
                  {plan.description}
                </p>
              </div>

              <div className="mb-8 flex items-baseline gap-1 relative z-10">
                <span
                  className={`text-4xl font-bold tracking-[-0.03em] ${
                    plan.status === "coming-soon"
                      ? "text-[#6b6d68]"
                      : "text-[#f2f1ed]"
                  }`}
                >
                  {plan.price}
                </span>
                <span className="text-[#8d8f89] text-sm">{plan.period}</span>
              </div>

              <ul
                className={`space-y-4 mb-8 sm:mb-10 flex-1 relative z-10 ${
                  plan.status === "coming-soon"
                    ? "text-[#6b6d68]"
                    : "text-[#b5b6b0]"
                }`}
              >
                {plan.features.map((feature, fidx) => (
                  <li
                    key={`${plan.name}-feature-${fidx}`}
                    className="flex gap-3 text-sm"
                  >
                    {plan.status === "coming-soon" ? (
                      <Search className="w-4 h-4 text-[#6b6d68] mt-0.5 flex-shrink-0 rotate-90" />
                    ) : (
                      <Check
                        className={`w-5 h-5 mt-0.5 flex-shrink-0 ${
                          plan.isPrimary ? "text-[#d5e65b]" : "text-[#b5b6b0]"
                        }`}
                      />
                    )}
                    <span className="leading-snug">{feature}</span>
                  </li>
                ))}
              </ul>

              <div className="relative z-10">
                {plan.status === "active" ? (
                  <Link
                    href={plan.href}
                    className={`flex w-full items-center justify-center gap-2 py-3 rounded-lg font-bold text-sm transition-colors ${
                      plan.isPrimary
                        ? "bg-[#d5e65b] text-[#080808] hover:bg-[#e1ef78]"
                        : "bg-[#f2f1ed] text-[#080808] hover:bg-white"
                    }`}
                  >
                    {plan.cta} <ArrowRight className="w-4 h-4" />
                  </Link>
                ) : (
                  <button
                    disabled
                    className="w-full py-3 rounded-lg font-bold text-sm border border-white/[0.06] text-[#6b6d68] cursor-not-allowed bg-white/[0.02]"
                  >
                    {plan.cta}
                  </button>
                )}
              </div>
            </m.div>
          ))}
        </m.div>
      </div>
    </section>
  );
}
