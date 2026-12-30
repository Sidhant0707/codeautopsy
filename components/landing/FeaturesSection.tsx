"use client";

import { m } from "framer-motion";
import { Network } from "lucide-react";
import {
  SectionHeader,
  stagger,
  fadeUp,
} from "@/components/ui/landing-widgets";
import { capabilities } from "@/lib/constants/landing";

export default function FeaturesSection() {
  return (
    <section
      id="features"
      className="py-24 sm:py-32 px-4 sm:px-6 bg-[#000000] border-t border-white/[0.06] relative z-10 scroll-mt-28"
    >
      <div className="max-w-7xl mx-auto">
        <SectionHeader
          eyebrow="Codebase intelligence"
          title="Understand structure, runtime behavior, and change risk."
          description="Static dependency analysis, AI-assisted explanations, error diagnostics, and optional sandbox execution in one workspace."
          icon={Network}
        />

        <m.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, margin: "-100px" }}
          variants={stagger}
          className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-10 gap-y-12 border-t border-white/[0.08] pt-12"
        >
          {capabilities.map((cap) => (
            <m.div
              key={cap.title}
              variants={fadeUp}
              className="group relative flex flex-col pt-5 border-t border-white/[0.12] hover:border-[#d5e65b]/60 transition-colors duration-200"
            >
              <div className="mb-4 flex items-center justify-between gap-4">
                <span className="inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.16em] text-[#8d8f89] [font-family:var(--font-archive-mono),var(--font-mono),monospace]">
                  <cap.icon className="w-3.5 h-3.5 text-[#d5e65b]" aria-hidden="true" />
                  {cap.label}
                </span>
              </div>

              <h3 className="text-xl font-bold text-[#f2f1ed] tracking-[-0.02em]">
                {cap.title}
              </h3>
              <p className="mt-1 mb-3 text-xs text-[#d5e65b] [font-family:var(--font-archive-mono),var(--font-mono),monospace]">
                {cap.subtitle}
              </p>
              <p className="text-sm text-[#b5b6b0] leading-relaxed">
                {cap.description}
              </p>
            </m.div>
          ))}
        </m.div>
      </div>
    </section>
  );
}
