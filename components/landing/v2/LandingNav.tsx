"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Crosshair, LogOut, Menu, X } from "lucide-react";
import { createClient } from "@/lib/supabase-browser";
import type { User } from "@supabase/supabase-js";

const NAV_LINKS = [
  { label: "Report", href: "#findings" },
  { label: "Method", href: "#method" },
  { label: "PR impact", href: "#impact" },
  { label: "Live X-ray", href: "#live" },
  { label: "Pricing", href: "#pricing" },
  { label: "Docs", href: "/docs" },
];

export default function LandingNav() {
  const [user, setUser] = useState<User | null>(null);
  const [open, setOpen] = useState(false);
  const supabase = useMemo(() => createClient(), []);

  useEffect(() => {
    let mounted = true;

    supabase.auth.getUser().then(({ data }) => {
      if (mounted) setUser(data.user);
    });

    const { data: listener } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        if (mounted) setUser(session?.user ?? null);
      },
    );

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, [supabase]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  async function handleSignOut() {
    await supabase.auth.signOut();
    window.location.href = "/";
  }

  return (
    <header className="sticky top-0 z-40 border-b border-rule bg-paper/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-5 sm:px-8">
        <Link
          href="/"
          className="flex items-center gap-2.5 rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink"
        >
          <span className="flex size-8 items-center justify-center rounded-[3px] bg-ink text-paper">
            <Crosshair className="size-4" aria-hidden />
          </span>
          <span className="text-lg font-bold tracking-tight text-ink">
            CodeAutopsy
          </span>
        </Link>

        <nav aria-label="Primary" className="hidden lg:block">
          <ul className="flex items-center gap-7">
            {NAV_LINKS.map((link) => (
              <li key={link.label}>
                <Link
                  href={link.href}
                  className="text-sm font-medium text-soft transition-colors hover:text-ink"
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <div className="hidden items-center gap-4 lg:flex">
          {user ? (
            <>
              <Link
                href="/dashboard"
                className="text-sm font-medium text-soft transition-colors hover:text-ink"
              >
                Dashboard
              </Link>
              <button
                type="button"
                onClick={handleSignOut}
                aria-label="Sign out"
                title="Sign out"
                className="flex size-9 items-center justify-center rounded-[4px] border border-rule text-soft transition-colors hover:border-ink hover:text-ink"
              >
                <LogOut className="size-4" aria-hidden />
              </button>
            </>
          ) : (
            <Link
              href="/login"
              className="text-sm font-medium text-soft transition-colors hover:text-ink"
            >
              Sign in
            </Link>
          )}
          <Link
            href="#dissect"
            className="rounded-[4px] bg-ink px-4 py-2 text-sm font-semibold text-paper transition-colors hover:bg-ink-2"
          >
            Dissect a repo
          </Link>
        </div>

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls="landing-mobile-nav"
          aria-label={open ? "Close menu" : "Open menu"}
          className="flex size-10 items-center justify-center rounded-[4px] border border-rule text-ink lg:hidden"
        >
          {open ? (
            <X className="size-5" aria-hidden />
          ) : (
            <Menu className="size-5" aria-hidden />
          )}
        </button>
      </div>

      {open && (
        <div
          id="landing-mobile-nav"
          className="border-t border-rule bg-paper px-5 pb-6 pt-3 lg:hidden"
        >
          <nav aria-label="Mobile">
            <ul className="flex flex-col">
              {NAV_LINKS.map((link) => (
                <li key={link.label}>
                  <Link
                    href={link.href}
                    onClick={() => setOpen(false)}
                    className="block border-b border-rule py-3 text-base font-medium text-ink"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <div className="mt-5 flex flex-col gap-3">
            <Link
              href="#dissect"
              onClick={() => setOpen(false)}
              className="rounded-[4px] bg-ink px-4 py-3 text-center text-sm font-semibold text-paper"
            >
              Dissect a repo
            </Link>
            {user ? (
              <>
                <Link
                  href="/dashboard"
                  onClick={() => setOpen(false)}
                  className="rounded-[4px] border border-rule px-4 py-3 text-center text-sm font-medium text-ink"
                >
                  Dashboard
                </Link>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="rounded-[4px] border border-rule px-4 py-3 text-center text-sm font-medium text-soft"
                >
                  Sign out
                </button>
              </>
            ) : (
              <Link
                href="/login"
                onClick={() => setOpen(false)}
                className="rounded-[4px] border border-rule px-4 py-3 text-center text-sm font-medium text-ink"
              >
                Sign in
              </Link>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
