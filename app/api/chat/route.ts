import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase-server";
import { ratelimitChatAnon } from "@/lib/ratelimit";
import { checkUsageLimit } from "@/lib/usage";
import {
  GROQ_MODELS,
  reasoningParams,
  CHAT_MAX_MESSAGES,
  CHAT_MAX_MESSAGE_CHARS,
} from "@/lib/ai/groq";

export const maxDuration = 60;
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ── Groq config ───────────────────────────────────────────────────────────────
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_URL     = "https://api.groq.com/openai/v1/chat/completions";

// Free tier
const FREE_MODEL        = GROQ_MODELS.fast;
const FREE_CONTEXT_SIZE = 6_000;
const FREE_MAX_TOKENS   = 1_024;

// Pro tier  
const PRO_MODEL        = GROQ_MODELS.primary;
const PRO_CONTEXT_SIZE = 14_000;
const PRO_MAX_TOKENS   = 2_048;

// ── Types ─────────────────────────────────────────────────────────────────────
interface ChatMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

interface RequestBody {
  messages: ChatMessage[];
  repoContext?: unknown;
}

// ── Helper: build a typed error response ─────────────────────────────────────
function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

// ── Route handler ─────────────────────────────────────────────────────────────
export async function POST(req: NextRequest) {
  // 1. Guard: API key must be present
  if (!GROQ_API_KEY) {
    console.error("GROQ_API_KEY is not set.");
    return errorResponse("Server misconfiguration: missing API key.", 500);
  }

  // 2. Parse + validate body
  let body: RequestBody;
  try {
    body = await req.json();
  } catch {
    return errorResponse("Invalid JSON body.", 400);
  }

  const { messages, repoContext } = body;

  if (!Array.isArray(messages) || messages.length === 0) {
    return errorResponse("'messages' must be a non-empty array.", 400);
  }

  // 3. Auth + plan check via Supabase
  let isPro = false;
  let isSignedIn = false;

  try {
    const supabase = await createClient();

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (user) {
      isSignedIn = true;
      // Fetch plan tier
      const { data: profile } = await supabase
        .from("profiles")
        .select("plan_tier")
        .eq("id", user.id)
        .single();

      isPro = profile?.plan_tier === "pro";

      // Rate-limit free users only
      if (!isPro) {
        const isUnderLimit = await checkUsageLimit(supabase, user.id, user.email);
        if (!isUnderLimit) {
          return NextResponse.json(
            {
              error: "RATE_LIMIT_REACHED",
              message: "Daily free limit reached. Upgrade to Pro for unlimited access.",
            },
            { status: 429 }
          );
        }
      }
    }
  } catch (authErr) {
    // Non-fatal: unauthenticated users fall through as free-tier
    console.warn("Auth check failed, treating as free user:", authErr);
  }

  // Anonymous visitors are limited by IP so they cannot drain the API quota
  if (!isSignedIn) {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "127.0.0.1";
    const { success } = await ratelimitChatAnon.limit(ip);
    if (!success) {
      return errorResponse("RATE_LIMIT_REACHED", 429);
    }
  }

  // 4. Select tier config
  const model       = isPro ? PRO_MODEL        : FREE_MODEL;
  const contextSize = isPro ? PRO_CONTEXT_SIZE : FREE_CONTEXT_SIZE;
  const maxTokens   = isPro ? PRO_MAX_TOKENS   : FREE_MAX_TOKENS;

  // 5. Build system prompt with truncated repo context
  const contextText = repoContext
    ? JSON.stringify(repoContext).slice(0, contextSize)
    : "No repository context provided.";

  const systemPrompt = `You are a Senior Systems Architect with deep expertise in software design, \
architecture patterns, and code analysis.

Analyze the repository context below to answer the user's questions accurately and concisely. \
When referencing files or modules, cite them by name. If the context is insufficient to answer \
definitively, say so clearly rather than guessing.

REPOSITORY CONTEXT (JSON):
${contextText}`;

  // Only recent user/assistant turns are accepted from the client
  const history = messages
    .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
    .slice(-CHAT_MAX_MESSAGES)
    .map((m) => ({ role: m.role, content: m.content.slice(0, CHAT_MAX_MESSAGE_CHARS) }));

  // 6. Call Groq with streaming
  let groqRes: Response;
  try {
    groqRes = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: systemPrompt }, ...history],
        temperature: 0.1,
        max_tokens: maxTokens,
        ...reasoningParams(model),
        stream: true,
      }),
    });
  } catch (networkErr) {
    console.error("Network error reaching Groq:", networkErr);
    return errorResponse("Failed to reach Groq API. Please retry.", 502);
  }

  // 7. Surface Groq-level errors clearly
  if (!groqRes.ok) {
    const errText = await groqRes.text();
    console.error(`Groq ${groqRes.status} error:`, errText);

    // Parse Groq error for a cleaner client message
    let clientMessage = `Groq API Error (${groqRes.status})`;
    try {
      const parsed = JSON.parse(errText);
      if (parsed?.error?.message) clientMessage = parsed.error.message;
    } catch {
      
    }

    return errorResponse(clientMessage, groqRes.status >= 500 ? 502 : groqRes.status);
  }

  // 8. Stream the response body back to the client
  return new Response(groqRes.body, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",      
      Connection: "keep-alive",
    },
  });
}