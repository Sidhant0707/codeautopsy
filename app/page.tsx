import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque } from "next/font/google";
import LandingNav from "@/components/landing/v2/LandingNav";
import LandingHero from "@/components/landing/v2/LandingHero";
import FindingsSection from "@/components/landing/v2/FindingsSection";
import MethodSection from "@/components/landing/v2/MethodSection";
import BlastRadiusSection from "@/components/landing/v2/BlastRadiusSection";
import LiveXraySection from "@/components/landing/v2/LiveXraySection";
import LandingPricing from "@/components/landing/v2/LandingPricing";
import LandingFooter from "@/components/landing/v2/LandingFooter";

const atlas = Bricolage_Grotesque({
  subsets: ["latin"],
  variable: "--font-bricolage",
  display: "swap",
});

export const metadata: Metadata = {
  title: "CodeAutopsy — Dissect any codebase before you touch it",
  description:
    "Paste a GitHub URL and get the anatomy of any repository in seconds: dependency map, articulation points, import cycles, a plain-English guide, PR blast radius and a live X-ray of the running app.",
  alternates: { canonical: "/" },
};

export const viewport: Viewport = {
  themeColor: "#f2f3ed",
  width: "device-width",
  initialScale: 1,
};

const STACKS = [
  "Next.js",
  "React",
  "Remix",
  "SvelteKit",
  "Python",
  "Express",
  "Fastify",
  "Hono",
];

export default function Home() {
  return (
    <div
      className={`${atlas.variable} landing-atlas font-atlas relative min-h-screen overflow-x-hidden bg-paper text-ink`}
    >
      <LandingNav />
      <main>
        <LandingHero />

        <div className="border-b border-rule bg-paper-2/60">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4 font-atlas-mono text-[11px] uppercase tracking-[0.14em] text-soft sm:px-8">
            <span className="text-ink">Reads repos built with</span>
            {STACKS.map((stack) => (
              <span key={stack} className="inline-flex items-center gap-4">
                <span aria-hidden className="size-1 rounded-full bg-rule" />
                {stack}
              </span>
            ))}
          </div>
        </div>

        <FindingsSection />
        <MethodSection />
        <BlastRadiusSection />
        <LiveXraySection />
        <LandingPricing />
      </main>
      <LandingFooter />
    </div>
  );
}
