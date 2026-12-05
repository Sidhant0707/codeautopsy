import { streamAnalyzeWithCerebras } from "@/lib/cerebras";
import { after, NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { checkAiUsageLimit, insertAiUsage } from "@/lib/ai-usage";
import { APIError } from "openai";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    // ── 1. Auth ──────────────────────────────────────────────────────────────
    const cookieStore = await cookies();

    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return cookieStore.getAll();
          },
          setAll(cookiesToSet) {
            try {
              cookiesToSet.forEach(({ name, value, options }) =>
                cookieStore.set(name, value, options),
              );
            } catch {}
          },
        },
      },
    );

    const {
      data: { user },
    } = await supabase.auth.getUser();

    // ── 2. Gate: not logged in ────────────────────────────────────────────────
    if (!user) {
      return NextResponse.json(
        { error: "AI_AUTH_REQUIRED" },
        { status: 401 },
      );
    }

    // ── 3. Parse body ─────────────────────────────────────────────────────────
    const body = await req.json();
    const {
      repoUrl,       // ← used for cache lookup
      commitSha,     // ← a new commit needs a new analysis
      repoName,
      description,
      entryPoints,
      topFiles,
      fileContents,
      blastRadiusTargets,
      healthMetrics,
    } = body;

    // ── 4. Cache check — a cached answer costs nothing, so it skips the usage gate
    if (repoUrl && commitSha) {
      const { data: cached } = await supabase
        .from("analyses")
        .select("ai_response")
        .eq("repo_url", repoUrl)
        .eq("user_id", user.id)
        .eq("commit_sha", commitSha)
        .not("ai_response", "is", null)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (cached?.ai_response) {
        console.log("[ai] Cache hit — returning stored response, 0 tokens spent");
        const encoder = new TextEncoder();
        const cachedStream = new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                typeof cached.ai_response === "string"
                  ? cached.ai_response
                  : JSON.stringify(cached.ai_response),
              ),
            );
            controller.close();
          },
        });

        return new Response(cachedStream, {
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
          },
        });
      }
    }

    // ── 5. Gate: usage limit ──────────────────────────────────────────────────
    const { allowed, used, limit } = await checkAiUsageLimit(
      supabase,
      user.id,
      user.email,
    );

    if (!allowed) {
      return NextResponse.json(
        { error: "AI_LIMIT_REACHED", used, limit },
        { status: 402 },
      );
    }

    // ── 6. Stream AI response ─────────────────────────────────────────────────
    const responseStream = await streamAnalyzeWithCerebras(
      repoName,
      description,
      entryPoints,
      topFiles,
      fileContents,
      blastRadiusTargets,
      healthMetrics,
    );

    // ── 7. Tee the stream: client gets it live, we accumulate to cache ────────
    const [clientStream, storeStream] = responseStream.body!.tee();

    // Background: accumulate the full response and store it for this commit.
    // after() keeps the serverless function alive until the work finishes.
    if (repoUrl && commitSha) {
      after(
        (async () => {
          try {
            const fullResponse = await new Response(storeStream).text();
            JSON.parse(fullResponse); // never cache an incomplete answer

            const { data: updated, error } = await supabase
              .from("analyses")
              .update({ ai_response: fullResponse })
              .eq("repo_url", repoUrl)
              .eq("user_id", user.id)
              .eq("commit_sha", commitSha)
              .select("id");

            if (error) console.error("[ai] Cache store failed:", error.message);
            else if (!updated?.length) console.warn("[ai] Cache store matched no rows");
            else console.log("[ai] AI response cached for future calls");
          } catch (err) {
            console.error("[ai] Cache store threw:", err);
          }
        })(),
      );
    } else {
      // Nothing to cache under — release the tee'd branch
      storeStream.cancel();
    }

    // ── 8. Record usage after stream is kicked off ────────────────────────────
    // Non-blocking — never fails the response
    after(
      insertAiUsage(supabase, user.id, repoName ?? "unknown").catch((err) =>
        console.error("[ai] Usage insert failed:", err),
      ),
    );

    return new Response(clientStream, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
      },
    });
  } catch (error) {
    console.error("AI Streaming Error:", error);
    // Surface provider throttling distinctly from genuine server faults
    if (error instanceof APIError && (error.status === 429 || error.status === 413)) {
      return NextResponse.json(
        { error: "AI_PROVIDER_LIMIT" },
        { status: error.status },
      );
    }
    return NextResponse.json(
      { error: "Failed to generate AI analysis stream" },
      { status: 500 },
    );
  }
}