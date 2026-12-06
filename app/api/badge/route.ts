export const runtime = 'edge';

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";



const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const repoParam = searchParams.get("repo");
    const ownerParam = searchParams.get("owner");

    if (!repoParam) {
      return new NextResponse("Missing repo parameter", { status: 400 });
    }

    // Accepts ?repo=owner/name, ?repo=https://github.com/owner/name,
    // or ?owner=owner&repo=name (the format the GitHub Action sync uses).
    const repoPath = (ownerParam ? `${ownerParam}/${repoParam}` : repoParam)
      .replace(/^https?:\/\/github\.com\//i, "")
      .replace(/\.git$/i, "")
      .replace(/\/+$/, "");

    // repo_name is stored lowercased as "owner/name", so it matches no matter
    // how the URL was typed when the repo was analysed.
    const { data: cached } = await supabase
      .from("analyses")
      .select("result_json")
      .eq("repo_name", repoPath.toLowerCase())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    
    let grade = "-";
    let score = "0";
    let colorHex = "#64748b"; 
    let statusText = "Unscanned";

    
    // Private repositories never get a public grade.
    if (cached?.result_json?.healthMetrics && cached.result_json.isPrivate !== true) {
      const metrics = cached.result_json.healthMetrics;
      // "N/A" (no import graph) doesn't fit the grade box; show a dash instead.
      grade = metrics.grade === "N/A" ? "-" : metrics.grade;
      score = metrics.grade === "N/A" ? "-" : String(metrics.score);
      statusText = metrics.status || "Analyzed";

      
      if (grade === "A") colorHex = "#10b981"; 
      else if (grade === "B") colorHex = "#3b82f6"; 
      else if (grade === "C") colorHex = "#f59e0b"; 
      else if (grade === "D") colorHex = "#f97316"; 
      else if (grade === "F") colorHex = "#ef4444"; 
    }

    
    
    
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="310" height="44" viewBox="0 0 310 44" fill="none">
      <rect width="310" height="44" rx="8" fill="#0a0a0a" stroke="#222222" stroke-width="1.5"/>
      
      <!-- Glowing Letter Grade Box -->
      <rect x="6" y="6" width="32" height="32" rx="6" fill="${colorHex}15" stroke="${colorHex}40" stroke-width="1"/>
      <text x="22" y="27" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="18" font-weight="900" fill="${colorHex}" text-anchor="middle">${grade}</text>
      
      <!-- CodeAutopsy Branding -->
      <text x="52" y="18" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="9" font-weight="800" fill="#64748b" letter-spacing="1.5">CODEAUTOPSY HEALTH</text>
      
      <!-- Status Text -->
      <text x="52" y="32" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="13" font-weight="600" fill="#f8fafc">${statusText}</text>
      
      <!-- Score Pill -->
      <rect x="250" y="12" width="50" height="20" rx="10" fill="${colorHex}10" stroke="${colorHex}30" stroke-width="1"/>
      <text x="275" y="25" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="11" font-weight="bold" fill="${colorHex}" text-anchor="middle">${score}/100</text>
    </svg>`;

    
    return new NextResponse(svg.trim(), {
      status: 200,
      headers: {
        "Content-Type": "image/svg+xml",
        "Cache-Control": "public, max-age=300, s-maxage=300, stale-while-revalidate=86400",
      },
    });

  } catch (error) {
    console.error("Badge generation error:", error);
    return new NextResponse("Error generating badge", { status: 500 });
  }
}