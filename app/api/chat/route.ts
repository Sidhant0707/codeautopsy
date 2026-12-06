import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase-server";
import { ratelimitChatAnon } from "@/lib/ratelimit";
import { checkUsageLimit, isAdmin } from "@/lib/usage";
import { githubUserIdOf, resolveRepoAccess } from "@/lib/github/repo-access";
import {
  buildChatPrompt,
  fetchChatFiles,
  parseChatRepo,
  parseInlineFiles,
  type ChatFile,
} from "@/lib/chat/context";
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
const FREE_MAX_FILES    = 5;

// Pro tier  
const PRO_MODEL        = GROQ_MODELS.primary;
const PRO_CONTEXT_SIZE = 14_000;
const PRO_MAX_TOKENS   = 2_048;
const PRO_MAX_FILES    = 8;

// ── Types ─────────────────────────────────────────────────────────────────────
interface ChatMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

interface RequestBody {
  messages: ChatMessage[];
  /** New clients: repo identity + the files to read, chosen in the browser. */
  repo?: unknown;
  /** Local uploads only: file contents, since GitHub can't serve them. */
  inlineFiles?: unknown;
  /** Old clients (open tabs from before this deploy): the whole analysis. */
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

  const { messages, repoContext, repo, inlineFiles } = body;

  if (!Array.isArray(messages) || messages.length === 0) {
    return errorResponse("'messages' must be a non-empty array.", 400);
  }

  // 3. Auth + plan check via Supabase
  let isPro = false;
  let isSignedIn = false;
  let userGithubToken: string | undefined;
  let githubUserId: string | undefined;
  let userIsAdmin = false;

  try {
    const supabase = await createClient();

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (user) {
      isSignedIn = true;
      githubUserId = githubUserIdOf(user);
      userIsAdmin = isAdmin(user.email);
      // Users who signed in with GitHub read files with their own token (same as /api/analyze).
      if (user.app_metadata?.provider === "github") {
        const { data: { session } } = await supabase.auth.getSession();
        userGithubToken = session?.provider_token ?? undefined;
      }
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

  // 5. Build the system prompt from the files that matter for this question
  const question = [...messages].reverse().find((m) => m?.role === "user")?.content ?? "";
  const maxFiles = isPro ? PRO_MAX_FILES : FREE_MAX_FILES;
  const repoInfo = parseChatRepo(repo, maxFiles);
  let systemPrompt: string;
  let sources: string[] = [];

  if (repoInfo) {
    let files: ChatFile[] = parseInlineFiles(inlineFiles, maxFiles, contextSize);
    if (files.length === 0 && repoInfo.files.length > 0) {
      // Same rules as analysis: private repos only through the GitHub App,
      // for users whose GitHub account can see them.
      const access = await resolveRepoAccess(repoInfo.owner, repoInfo.repo, {
        githubUserId,
        isPro,
        isAdmin: userIsAdmin,
        userToken: userGithubToken,
      });
      if (!access.ok) return errorResponse(access.message, access.status);
      files = await fetchChatFiles(repoInfo, access.token);
    }
    ({ prompt: systemPrompt, sources } = buildChatPrompt(repoInfo, files, String(question), contextSize));
  } else {
    // Old clients: truncated analysis JSON (kept so open tabs keep working).
    const contextText = repoContext
      ? JSON.stringify(repoContext).slice(0, contextSize)
      : "No repository context provided.";
    systemPrompt = `You are a Senior Systems Architect. Answer questions about the repository below \
accurately and concisely, citing files by name. If the context is insufficient, say so.

REPOSITORY CONTEXT (JSON):
${contextText}`;
  }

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
      // Files the answer was based on, shown under the reply.
      "X-Chat-Sources": sources.map(encodeURIComponent).join(","),
    },
  });
}