"use client";

import { m } from "framer-motion";
import { Cpu } from "lucide-react";
import {
  SectionHeader,
  stagger,
  fadeUp,
  ease,
} from "@/components/ui/landing-widgets";
import { workflow } from "@/lib/constants/landing";

export default function WorkflowSection() {
  return (
    <section
      id="about"
      className="py-24 sm:py-32 px-4 sm:px-6 bg-[#050505] relative z-10 border-y border-white/[0.06] scroll-mt-28"
    >
      <div className="max-w-7xl mx-auto">
        <SectionHeader
          eyebrow="How it works"
          title="Deterministic structure first. AI context second."
          description="CodeAutopsy builds a real dependency model before calling an LLM, so explanations stay anchored to files, imports, and entry points."
          icon={Cpu}
        />

        {/* Connected horizontal progression on desktop, vertical rail on mobile */}
        <m.ol
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, margin: "-60px" }}
          variants={stagger}
          className="relative mt-16 grid grid-cols-1 lg:grid-cols-4 gap-10 lg:gap-8 list-none p-0 m-0"
        >
          {/* Desktop connecting line */}
          <div
            aria-hidden="true"
            className="hidden lg:block absolute left-4 right-4 top-[17px] h-px bg-white/[0.12]"
          />
          {/* Mobile vertical connecting rail */}
          <div
            aria-hidden="true"
            className="lg:hidden absolute left-[17px] top-4 bottom-4 w-px bg-white/[0.12]"
          />

          {workflow.map((item, index) => (
            <m.li
              key={item.title}
              variants={fadeUp}
              className="relative flex lg:flex-col items-start gap-5 lg:gap-5"
            >
              <div className="relative z-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#d5e65b]/50 bg-[#050505] text-[11px] font-bold text-[#d5e65b] [font-family:var(--font-archive-mono),var(--font-mono),monospace]">
                0{index + 1}
              </div>

              <div className="min-w-0 pt-0.5 lg:pt-2">
                <h3 className="text-lg font-bold text-[#f2f1ed] mb-2 tracking-[-0.015em]">
                  {item.title}
                </h3>
                <p className="text-sm leading-relaxed text-[#b5b6b0]">
                  {item.text}
                </p>
              </div>
            </m.li>
          ))}
        </m.ol>

        {/* Secondary illustrative CLI strip */}
        <m.div
          initial={{ opacity: 0, y: 18 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.65, ease }}
          className="mt-16 pt-8 border-t border-white/[0.06] grid grid-cols-1 lg:grid-cols-[240px_1fr] gap-6 items-start"
        >
          <div>
            <div className="text-[11px] uppercase tracking-[0.14em] text-[#8d8f89] [font-family:var(--font-archive-mono),var(--font-mono),monospace]">
              CLI &amp; REST API
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#8d8f89]">
              Illustrative terminal output. Sandbox execution (Live X-ray) runs only when
              requested inside the web app.
            </p>
          </div>

          <div className="rounded-lg border border-white/[0.07] bg-[#080909] px-5 py-4 text-xs sm:text-[13px] space-y-1.5 overflow-x-auto [font-family:var(--font-archive-mono),var(--font-mono),monospace]">
            <div className="text-[#f2f1ed]">
              <span className="text-[#8d8f89]">$ </span>npx codeautopsy-cli analyze
              https://github.com/owner/repo
            </div>
            <div className="text-[#b5b6b0]">
              <span className="text-[#d5e65b]">›</span> Calls POST /api/v1/analyze ·
              optional <span className="text-[#f2f1ed]">CODEAUTOPSY_API_KEY</span> for
              higher hourly limits
            </div>
            <div className="text-[#8d8f89]">
              · Prints branch, file &amp; edge counts, cache status, static health grade,
              and top 3 role-tagged files
            </div>
          </div>
        </m.div>
      </div>
    </section>
  );
}
