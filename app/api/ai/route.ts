import { streamAnalyzeWithCerebras } from "@/lib/cerebras";
import { after, NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { insertAiUsage } from "@/lib/usage";
import {
  AI_TICKET_MAX_USES,
  AI_TICKET_TTL_MS,
  SHARED_SUMMARY_TTL_S,
  readAiTicket,
  sharedSummaryKey,
  ticketCovers,
} from "@/lib/ai-ticket";
import { redis } from "@/lib/ratelimit";
import { APIError } from "openai";

export const runtime = "nodejs";

const STREAM_HEADERS = {
  "Content-Type": "text/plain; charset=utf-8",
  "Cache-Control": "no-cache",
  "Connection": "keep-alive",
};

/** A stored summary, sent the same way as a live one. */
function storedSummary(text: string): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
  return new Response(stream, { headers: STREAM_HEADERS });
}

export async function POST(req: NextRequest) {
  try {
    // ── 1. Who is asking (signing in is optional) ────────────────────────────
    // The summary is part of an autopsy, which /api/analyze has already counted
    // against the visitor's daily limit; the pass it issued is checked below.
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

    // ── 2. Parse body ─────────────────────────────────────────────────────────
    const body = await req.json();
    const {
      aiTicket,      // ← issued by /api/analyze with this autopsy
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

    // ── 3. Cache check — your own stored answer costs nothing, so it needs no pass
    if (user && repoUrl && commitSha) {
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
        return storedSummary(
          typeof cached.ai_response === "string" ? cached.ai_response : JSON.stringify(cached.ai_response),
        );
      }
    }

    // ── 4. The autopsy's pass: this repo and commit, not expired, used at most twice
    const ticket = readAiTicket(aiTicket);
    if (!ticket || !ticketCovers(ticket, { repoName, commitSha, userId: user?.id })) {
      return NextResponse.json({ error: "AI_TICKET_INVALID" }, { status: 403 });
    }

    // ── 5. A public repo's summary for this commit, from anyone's earlier autopsy
    // (a reload, or another visitor). Costs no LLM call and doesn't use up the pass.
    const sharedKey = sharedSummaryKey(ticket);
    if (sharedKey) {
      try {
        // Upstash parses stored JSON on the way out; turn it back into text.
        const hit = await redis.get<unknown>(sharedKey);
        const text = typeof hit === "string" ? hit : hit != null ? JSON.stringify(hit) : null;
        if (text) {
          console.log("[ai] Shared summary hit — 0 tokens spent");
          return storedSummary(text);
        }
      } catch (err) {
        console.error("[ai] Couldn't read the shared summary:", err);
      }
    }

    try {
      const key = `ai-ticket:${ticket.j}`;
      const uses = await redis.incr(key);
      if (uses === 1) await redis.pexpire(key, AI_TICKET_TTL_MS);
      if (uses > AI_TICKET_MAX_USES) {
        return NextResponse.json({ error: "AI_TICKET_USED" }, { status: 403 });
      }
    } catch (err) {
      // The pass is still signed and short-lived; don't take the summary away when Redis is down.
      console.error("[ai] Couldn't count the pass's uses:", err);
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

    // Background: accumulate the full response and store it for this commit:
    // on the signed-in user's own analysis row, and for a public repo also under
    // the shared key. after() keeps the serverless function alive until it's done.
    const storeOnRow = !!(user && repoUrl && commitSha);
    if (storeOnRow || sharedKey) {
      after(
        (async () => {
          try {
            const fullResponse = await new Response(storeStream).text();
            JSON.parse(fullResponse); // never cache an incomplete answer

            if (sharedKey) {
              await redis
                .set(sharedKey, fullResponse, { ex: SHARED_SUMMARY_TTL_S })
                .catch((err) => console.error("[ai] Shared summary store failed:", err));
            }

            if (user && storeOnRow) {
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
            }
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
    // Non-blocking — never fails the response. Kept as a record; it no longer gates anything.
    if (user) {
      after(
        insertAiUsage(supabase, user.id, repoName ?? "unknown").catch((err) =>
          console.error("[ai] Usage insert failed:", err),
        ),
      );
    }

    return new Response(clientStream, { headers: STREAM_HEADERS });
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