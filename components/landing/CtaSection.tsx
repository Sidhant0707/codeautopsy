"use client";

import { m } from "framer-motion";
import { GitBranch, ArrowRight } from "lucide-react";
import { ease } from "@/components/ui/landing-widgets";

export default function CtaSection() {
  return (
    <section className="py-24 sm:py-32 px-4 sm:px-6 bg-[#000000] relative z-10">
      <div className="max-w-4xl mx-auto text-center">
        <m.div
          initial={{ opacity: 0, y: 30 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.8, ease }}
        >
          <div className="mx-auto mb-6 flex h-12 w-12 items-center justify-center rounded-md border border-white/[0.1] bg-[#0a0b0b]">
            <GitBranch className="h-6 w-6 text-[#d5e65b]" />
          </div>
          <h2 className="text-4xl sm:text-5xl font-bold mb-6 text-[#f2f1ed] tracking-[-0.03em] leading-[1.06]">
            Start with the repository.
            <br />
            Leave with the map.
          </h2>
          <p className="text-base sm:text-lg text-[#b5b6b0] mb-10 max-w-2xl mx-auto px-4">
            Paste a GitHub URL or select a local ZIP to explore dependencies,
            diagnose errors, and inspect what a change could affect.
          </p>
          <m.button
            onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            className="w-full sm:w-auto px-9 py-4 rounded-lg bg-[#d5e65b] text-[#080808] font-bold transition-colors hover:bg-[#e1ef78] flex items-center justify-center gap-2 mx-auto cursor-pointer"
          >
            Analyze now <ArrowRight className="w-4 h-4" />
          </m.button>
        </m.div>
      </div>
    </section>
  );
}
