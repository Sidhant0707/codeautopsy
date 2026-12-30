"use client";

import { m } from "framer-motion";
import { Users } from "lucide-react";
import {
  SectionHeader,
  stagger,
  fadeUp,
} from "@/components/ui/landing-widgets";
import { roleCards } from "@/lib/constants/landing";

export default function UseCasesSection() {
  return (
    <section className="py-24 sm:py-32 px-4 sm:px-6 bg-[#000000] relative z-10">
      <div className="max-w-7xl mx-auto">
        <SectionHeader
          eyebrow="Developer workflows"
          title="Concrete answers for everyday engineering work."
          description="Use CodeAutopsy when you need to understand a system, onboard faster, assess a pull request, or trace an error."
          icon={Users}
        />

        {/* Open editorial typography with subtle hairline separators — zero boxed cards */}
        <m.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, margin: "-80px" }}
          variants={stagger}
          className="grid grid-cols-1 md:grid-cols-2 border-t border-white/[0.08]"
        >
          {roleCards.map((role, idx) => (
            <m.div
              key={role.title}
              variants={fadeUp}
              className={`py-9 md:py-11 border-b border-white/[0.08] flex flex-col gap-3 ${
                idx % 2 === 0 ? "md:pr-12 md:border-r md:border-r-white/[0.08]" : "md:pl-12"
              }`}
            >
              <div className="flex items-center gap-3">
                <span className="text-[11px] text-[#d5e65b] [font-family:var(--font-archive-mono),var(--font-mono),monospace]">
                  0{idx + 1}
                </span>
                <h3 className="text-xl font-bold text-[#f2f1ed] tracking-[-0.02em]">
                  {role.title}
                </h3>
              </div>
              <p className="text-sm sm:text-[15px] text-[#b5b6b0] leading-relaxed pl-8">
                {role.text}
              </p>
            </m.div>
          ))}
        </m.div>
      </div>
    </section>
  );
}
