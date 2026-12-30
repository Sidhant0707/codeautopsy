import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Analytics } from "@vercel/analytics/next";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "CodeAutopsy | Codebase Intelligence & Dependency Exploration",
  description:
    "Explore repository architecture, trace dependencies, diagnose stack traces, review PR impact, and inspect supported apps in Live X-ray.",
  metadataBase: new URL("https://codeautopsy-lyart.vercel.app"),
  verification: {
    google: "c00IopCIPszhIWL0_m1d65gf9IbpT_CUR0gTQnafufQ",
  },
  openGraph: {
    title: "CodeAutopsy | See Inside Your Codebase",
    description:
      "Interactive dependency maps, error diagnostics, PR impact analysis, and optional Live X-ray runtime tracing for GitHub repositories.",
    url: "https://codeautopsy-lyart.vercel.app",
    siteName: "CodeAutopsy",
    images: [
      {
        url: "/og-image.png",
        width: 2400,
        height: 1260,
        alt: "CodeAutopsy Codebase Intelligence",
      },
    ],
    locale: "en_US",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "CodeAutopsy | See Inside Your Codebase",
    description:
      "Explore architecture, trace dependencies, diagnose errors, and assess what a change could affect.",
    creator: "@Sidhant07",
    images: ["/og-image.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "SoftwareApplication",
              name: "CodeAutopsy",
              description:
                "AI-powered GitHub repository analyzer. Visualize dependencies, detect fragile points, and understand codebases faster.",
              applicationCategory: "DeveloperApplication",
              operatingSystem: "Web",
              url: "https://codeautopsy-lyart.vercel.app",
              offers: {
                "@type": "Offer",
                price: "0",
                priceCurrency: "USD",
              },
              author: {
                "@type": "Person",
                name: "Sidhant Kumar",
                url: "https://sidcore.in",
              },
            }),
          }}
        />
      </head>
      <body className="min-h-full flex flex-col">
        {children}
        <Analytics />
      </body>
    </html>
  );
}
