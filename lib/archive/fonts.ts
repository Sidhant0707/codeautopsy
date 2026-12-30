import { DM_Mono, Inter } from "next/font/google";

/**
 * Fonts scoped exclusively to the Archive landing route (`app/page.tsx`).
 * Do NOT import this module in `app/layout.tsx` so unrelated routes avoid
 * downloading Inter / DM Mono.
 */
export const archiveSans = Inter({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-archive-sans",
  display: "swap",
});

export const archiveMono = DM_Mono({
  subsets: ["latin"],
  weight: ["400"],
  variable: "--font-archive-mono",
  display: "swap",
});
