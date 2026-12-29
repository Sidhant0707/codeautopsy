import Link from "next/link";
import { Crosshair } from "lucide-react";
import { FaGithub, FaLinkedin } from "react-icons/fa";
import { FaXTwitter } from "react-icons/fa6";
import SectionTag from "./SectionTag";

const COLUMNS = [
  {
    title: "Product",
    links: [
      { label: "Features", href: "/features" },
      { label: "Pricing", href: "/pricing" },
      { label: "PR scan", href: "/pr-scan" },
      { label: "Docs", href: "/docs" },
      { label: "Changelog", href: "/changelog" },
    ],
  },
  {
    title: "Company",
    links: [
      { label: "About", href: "/about" },
      { label: "Careers", href: "/careers" },
      { label: "Contact", href: "/contact" },
    ],
  },
  {
    title: "Legal",
    links: [
      { label: "Terms", href: "/terms" },
      { label: "Privacy", href: "/privacy" },
    ],
  },
];

const SOCIALS = [
  { name: "GitHub", href: "https://github.com/Sidhant0707", Icon: FaGithub },
  { name: "X (Twitter)", href: "https://x.com/SiDHANT0707", Icon: FaXTwitter },
  {
    name: "LinkedIn",
    href: "https://www.linkedin.com/in/sidhant07",
    Icon: FaLinkedin,
  },
];

export default function LandingFooter() {
  return (
    <footer className="relative overflow-hidden bg-ink text-paper">
      <div
        aria-hidden
        className="atlas-grid-light pointer-events-none absolute inset-0 opacity-40"
      />

      <div className="relative mx-auto max-w-7xl px-5 pt-20 sm:px-8 sm:pt-24">
        <div className="grid items-center gap-10 lg:grid-cols-2 lg:gap-16">
          <div>
            <SectionTag figure="Fig. 07" light>
              Start with one repo
            </SectionTag>
            <h2 className="mt-5 text-balance text-4xl font-bold tracking-[-0.03em] text-paper sm:text-5xl">
              Open the specimen.
            </h2>
            <p className="mt-4 max-w-md text-pretty text-base leading-relaxed text-paper/70">
              Paste a public GitHub URL or drop a zip. The first autopsy takes
              seconds, and there is nothing to install.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link
                href="#dissect"
                className="inline-flex items-center justify-center rounded-[4px] bg-paper px-5 py-3 text-sm font-semibold text-ink transition-colors hover:bg-paper-2"
              >
                Dissect a repo
              </Link>
              <Link
                href="/docs"
                className="inline-flex items-center justify-center rounded-[4px] border border-paper/25 px-5 py-3 text-sm font-semibold text-paper transition-colors hover:border-paper/60"
              >
                Read the docs
              </Link>
            </div>
          </div>

          <div className="rounded-[6px] border border-paper/20 bg-ink-2 p-5 sm:p-6">
            <p className="font-atlas-mono text-[11px] uppercase tracking-[0.16em] text-paper/50">
              Or from your terminal
            </p>
            <div className="mt-4 flex flex-col gap-3 font-atlas-mono text-xs text-paper/85 sm:text-sm">
              <p className="break-all">
                <span className="mr-2 text-signal">$</span>
                npm install -g codeautopsy-cli
              </p>
              <p className="break-all">
                <span className="mr-2 text-signal">$</span>
                codeautopsy analyze https://github.com/facebook/react
              </p>
            </div>
            <p className="mt-5 border-t border-paper/15 pt-4 text-sm leading-relaxed text-paper/60">
              No clone, no config. Add the GitHub Action or README badge when
              you want the same report on every pull request.
            </p>
          </div>
        </div>

        <div className="mt-16 grid gap-10 border-t border-paper/15 pt-10 sm:grid-cols-2 lg:grid-cols-5 lg:gap-8">
          <div className="lg:col-span-2">
            <div className="flex items-center gap-2.5">
              <span className="flex size-8 items-center justify-center rounded-[3px] bg-paper text-ink">
                <Crosshair className="size-4" aria-hidden />
              </span>
              <span className="text-lg font-bold tracking-tight text-paper">
                CodeAutopsy
              </span>
            </div>
            <p className="mt-4 max-w-xs text-sm leading-relaxed text-paper/60">
              The anatomy of any codebase, mapped in seconds. Static analysis
              first, AI for the explanation.
            </p>
          </div>

          {COLUMNS.map((column) => (
            <div key={column.title}>
              <h3 className="font-atlas-mono text-[11px] uppercase tracking-[0.18em] text-paper/50">
                {column.title}
              </h3>
              <ul className="mt-4 flex flex-col gap-2.5">
                {column.links.map((link) => (
                  <li key={link.label}>
                    <Link
                      href={link.href}
                      className="text-sm text-paper/75 transition-colors hover:text-paper"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="flex flex-col gap-4 border-t border-paper/15 py-6 sm:flex-row sm:items-center sm:justify-between">
          <p className="font-atlas-mono text-[11px] uppercase tracking-[0.14em] text-paper/50">
            © {new Date().getFullYear()} CodeAutopsy · Built by Sidhant Kumar
          </p>
          <div className="flex items-center gap-2">
            {SOCIALS.map((social) => (
              <a
                key={social.name}
                href={social.href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={social.name}
                title={social.name}
                className="flex size-9 items-center justify-center rounded-[3px] border border-paper/20 text-paper/70 transition-colors hover:border-paper/60 hover:text-paper"
              >
                <social.Icon className="size-4" aria-hidden />
              </a>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}
