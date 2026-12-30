"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { LazyMotion, domMax } from "framer-motion";
import Header from "@/components/Header";
import FeaturesSection from "@/components/landing/FeaturesSection";
import WorkflowSection from "@/components/landing/WorkflowSection";
import UseCasesSection from "@/components/landing/UseCasesSection";
import PricingSection from "@/components/landing/PricingSection";
import CtaSection from "@/components/landing/CtaSection";
import Footer from "@/components/Footer";
import ArchiveHeroBackdrop from "./ArchiveHero";
import ArchiveAnalyzerForm from "./ArchiveAnalyzerForm";
import styles from "./ArchiveHero.module.css";

// Strictly deferred: zero B1 playback code or assets download until the user opens Example.
const ArchiveExampleModal = dynamic(() => import("./ArchiveExampleModal"), {
  ssr: false,
});

// Lightweight DOM/SVG showcase lazy-loaded below the fold (zero recording.json fetch, zero WebGL).
const LiveXrayShowcase = dynamic(() => import("./LiveXrayShowcase"), {
  ssr: false,
});

export default function ArchiveLandingShell({
  fontClassName,
}: {
  fontClassName: string;
}) {
  const [activeMode, setActiveMode] = useState<"github" | "zip">("github");
  const [isShortLaptop, setIsShortLaptop] = useState(false);
  const [exampleOpen, setExampleOpen] = useState(false);
  const debugMode = useSyncExternalStore(
    () => () => {},
    () => new URLSearchParams(window.location.search).get("debug") === "1",
    () => false,
  );
  const exampleTriggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const check = () => {
      setIsShortLaptop(window.innerWidth >= 1024 && window.innerHeight <= 760);
    };
    check();
    window.addEventListener("resize", check, { passive: true });
    return () => window.removeEventListener("resize", check);
  }, []);

  const openExample = useCallback((trigger?: HTMLElement | null) => {
    exampleTriggerRef.current =
      trigger ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    setExampleOpen(true);
  }, []);

  const closeExample = useCallback(() => {
    setExampleOpen(false);
    const trigger = exampleTriggerRef.current;
    exampleTriggerRef.current = null;
    if (trigger && typeof trigger.focus === "function") {
      requestAnimationFrame(() => trigger.focus());
    }
  }, []);

  return (
    <LazyMotion features={domMax} strict>
      <div
        className={`${styles.archiveRoot} ${fontClassName} min-h-screen relative overflow-x-hidden bg-[#000000]`}
        data-mode={activeMode}
        data-short-laptop={isShortLaptop ? "true" : "false"}
      >
        <Header variant="archive" onExampleClick={() => openExample()} />

        <main id="main-content" tabIndex={-1}>
          <section className={styles.heroSection} aria-label="Analyze a repository">
            <ArchiveHeroBackdrop
              activeMode={activeMode}
              isShortLaptop={isShortLaptop}
            />
            <div className={styles.heroMain}>
              <ArchiveAnalyzerForm
                activeMode={activeMode}
                onModeChange={setActiveMode}
                onExploreExample={(trigger) => openExample(trigger)}
              />
            </div>
          </section>

          <LiveXrayShowcase />
          <FeaturesSection />
          <WorkflowSection />
          <UseCasesSection />
          <PricingSection />
          <CtaSection />
        </main>

        <Footer />

        {exampleOpen && (
          <ArchiveExampleModal onClose={closeExample} debugMode={debugMode} />
        )}
      </div>
    </LazyMotion>
  );
}
