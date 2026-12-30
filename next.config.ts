import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "vgbujcuwptvheqijyjbe.supabase.co",
      },
      {
        protocol: "https",
        hostname: "avatars.githubusercontent.com",
      },
      {
        protocol: "https",
        hostname: "api.dicebear.com",
      },
      {
        protocol: "https",
        hostname: "lh3.googleusercontent.com",
      },
    ],
  },
  // Live X-ray copies these files into each sandbox; ship them with the route.
  outputFileTracingIncludes: {
    "/api/live/start": ["./public/live-runner/**/*"],
  },
  // Versioned Archive hero & B1 animation assets are immutable; bump path segment (e.g. /archive/v2/) to bust caches.
  async headers() {
    return [
      {
        source: "/archive/v1/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
    ];
  },
};

export default nextConfig;