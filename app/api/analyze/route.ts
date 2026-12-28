/**
 * app/api/analyze/route.ts
 */

export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { ratelimitAuth, ratelimitFree, ratelimitPro, ratelimitRepeat, redis } from "@/lib/ratelimit";
import { cookies, headers } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { checkAutopsyLimit, isAdmin, markRanToday, ranToday, type AutopsyCheck } from "@/lib/usage";
import { GitHubAuthError, parseRepoUrl } from "@/lib/github";
import {
  INSTALL_APP_MESSAGE,
  githubUserIdOf,
  isGitHubAppConfigured,
  resolveRepoAccess,
} from "@/lib/github/repo-access";
import { processAndStoreCodebase } from "@/lib/rag";
import { issueAiTicket } from "@/lib/ai-ticket";
import {
  runAstPipeline,
  PipelineError,
  type PipelineResult,
} from "@/lib/pipeline/ast-pipeline";

// v15: whole-repo graph, commit-SHA cache key, Python imports, import cycles
const ANALYSIS_VERSION = 15;

// ── SafeStream ────────────────────────────────────────────────────────────────
class SafeStream {
  private closed = false;

  constructor(
    private readonly ctrl: ReadableStreamDefaultController,
    private readonly enc: TextEncoder,
    private readonly keepAlive: ReturnType<typeof setInterval>,
  ) {}

  send(payload: object): void {
    if (this.closed) return;
    try {
      this.ctrl.enqueue(this.enc.encode(JSON.stringify(payload)));
    } catch {
      this.close();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.keepAlive);
    try {
      this.ctrl.close();
    } catch {
    }
  }

  sendError(error: string, extra?: Record<string, unknown>): void {
    this.send({ error, ...extra });
    this.close();
  }
}

// ── Route Handler ─────────────────────────────────────────────────────────────
export async function POST(req: NextRequest) {
  // ── 1. Body parsing ────────────────────────────────────────────────────────
  let body: { repoUrl?: unknown; isLocal?: unknown; localFiles?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid or missing JSON body." }, { status: 400 });
  }

  const isLocal    = body.isLocal === true;
  const repoUrl    = typeof body.repoUrl === "string" ? body.repoUrl.trim() : undefined;
  const localFiles = Array.isArray(body.localFiles) ? body.localFiles : undefined;

  // ── 2. Input validation ────────────────────────────────────────────────────
  if (!isLocal && !repoUrl) {
    return NextResponse.json(
      { error: "repoUrl is required for non-local analysis." },
      { status: 400 },
    );
  }

  if (isLocal && !localFiles) {
    return NextResponse.json(
      { error: "localFiles is required for local analysis." },
      { status: 400 },
    );
  }

  // ── 3. Auth ────────────────────────────────────────────────────────────────
  const cookieStore = await cookies();
  const headerList  = await headers();
  const ip =
    headerList.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    headerList.get("x-real-ip") ||
    "127.0.0.1";

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return cookieStore.get(name)?.value;
        },
        set(name: string, value: string, options: { path?: string; domain?: string; maxAge?: number; expires?: Date; httpOnly?: boolean; secure?: boolean; sameSite?: boolean | "lax" | "strict" | "none" }) {
          try {
            cookieStore.set(name, value, options);
          } catch {
            // Handle edge cases where cookies cannot be set
          }
        },
        remove(name: string, options: { path?: string; domain?: string; maxAge?: number; expires?: Date; httpOnly?: boolean; secure?: boolean; sameSite?: boolean | "lax" | "strict" | "none" }) {
          try {
            cookieStore.set(name, "", { ...options, maxAge: 0 });
          } catch {
            // Handle edge cases where cookies cannot be removed
          }
        },
      },
    }
  );

  // Each repo counts once a day per visitor; running it again (or reloading the
  // page) is a repeat, which doesn't use up the daily limit.
  const parsedRepo = !isLocal && repoUrl ? parseRepoUrl(repoUrl) : null;
  const repoKey = parsedRepo ? `${parsedRepo.owner}/${parsedRepo.repo}`.toLowerCase() : null;

  let session  = null;
  let authUser = null;
  let isAuthor = false;
  let isPro    = false;
  let usage: AutopsyCheck | null = null;
  let repeat   = false;

  try {
    const { data: { session: s } } = await supabase.auth.getSession();
    session = s;

    if (session) {
      const { data: { user }, error: userError } = await supabase.auth.getUser();
      if (!userError && user) {
        authUser = user;
        isAuthor = user.email === process.env.AUTHOR_EMAIL;

        if (!isAuthor) {
          // Check pro status
          const { data: profile } = await supabase
            .from("profiles")
            .select("plan_tier")
            .eq("id", user.id)
            .single();

          isPro = profile?.plan_tier === "pro";

          usage = await checkAutopsyLimit(supabase, user.id, user.email, { repo: repoKey });
          // Also a repeat: a run today that saved nothing (private repo, or it failed).
          repeat = usage.repeat || (!!repoKey && (await ranToday(redis, user.id, repoKey)));
          if (!usage.allowed && !repeat) {
            return NextResponse.json(
              { error: "RATE_LIMIT_REACHED", message: "Daily limit reached." },
              { status: 429 },
            );
          }
        }
      }
    }
  } catch (err) {
    console.error("[analyze] Auth setup error:", err);
  }

  const userId = authUser?.id;

  // ── 4. Rate limiting ───────────────────────────────────────────────────────
  if (!isAuthor) {
    const identifier = userId ?? ip;
    if (!userId && repoKey) repeat = await ranToday(redis, ip, repoKey);

    // A repeat uses the reload cap, not the day's autopsies. Otherwise pro users
    // get a higher Upstash bucket, anon users the IP-based free bucket.
    const limiter = repeat
      ? ratelimitRepeat
      : !userId
      ? ratelimitFree
      : isPro
      ? ratelimitPro
      : ratelimitAuth;

    const { success, limit, reset, remaining } = await limiter.limit(identifier);

    if (!success) {
      return NextResponse.json(
        {
          error: "RATE_LIMIT_REACHED",
          message: repeat ? "This repo was re-run too many times today." : "Limit reached.",
          limit,
          remaining,
          reset,
        },
        { status: 429 },
      );
    }
    if (repoKey) await markRanToday(redis, identifier, repoKey);
  }

  // ── 5. GitHub token resolution ─────────────────────────────────────────────
  // Private repos are read through the CodeAutopsy GitHub App, and only for
  // users whose GitHub account can see them; public repos as before.
  const provider = authUser?.app_metadata?.provider;
  let githubToken: string | undefined =
    provider === "github" && session?.provider_token
      ? session.provider_token
      : process.env.GITHUB_FALLBACK_TOKEN;

  if (parsedRepo) {
    const access = await resolveRepoAccess(parsedRepo.owner, parsedRepo.repo, {
      githubUserId: githubUserIdOf(authUser),
      isPro,
      isAdmin: isAuthor || isAdmin(authUser?.email),
      userToken: provider === "github" ? session?.provider_token ?? undefined : undefined,
    });
    if (!access.ok) {
      return NextResponse.json({ error: access.message, code: access.code }, { status: access.status });
    }
    githubToken = access.token ?? githubToken;
  }

  if (!githubToken) {
    return NextResponse.json({ error: "Missing GitHub token." }, { status: 500 });
  }

  // Private results stay out of the shared analyses table unless you've
  // confirmed its row-level security only lets owners read their rows.
  const mayStore = (result: PipelineResult) =>
    !result.isPrivate || process.env.STORE_PRIVATE_ANALYSES === "true";

  // ── 6. Streaming response ──────────────────────────────────────────────────
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(ctrl) {
      const keepAlive = setInterval(() => {
        try {
          ctrl.enqueue(encoder.encode(" "));
        } catch {
          clearInterval(keepAlive);
        }
      }, 2_000);

      const safe = new SafeStream(ctrl, encoder, keepAlive);

      try {
        const result: PipelineResult = await runAstPipeline({
          repoUrl:    repoUrl ?? "",
          githubToken,
          isLocal,
          localFiles,
          checkCache: isLocal
            ? undefined
            : async (commitSha) => {
                const { data: cached, error: cacheError } = await supabase
                  .from("analyses")
                  .select("result_json")
                  .eq("repo_url", repoUrl)
                  .eq("commit_sha", commitSha)
                  .eq("analysis_version", ANALYSIS_VERSION)
                  .eq("user_id", userId ?? "")
                  .order("created_at", { ascending: false })
                  .limit(1)
                  .maybeSingle();

                if (cacheError) {
                  console.warn("[analyze] Cache query error:", cacheError.message);
                  return null;
                }

                return cached?.result_json ?? null;
              },
        });

        // ── Insert a row for logged-in users so the dashboard reflects every
        //    analysis, including re-runs of repos cached on an earlier day.
        //    For cached results, re-use the cached result_json so no
        //    re-processing is needed but the timestamp is fresh.
        //    A snapshot already saved today adds no row: a reload would
        //    otherwise save the whole result again each time.
        const savedToday = !!usage?.today?.commits.has(`${result.owner}/${result.repo}`.toLowerCase() + `@${result.branch}`);
        if (!isLocal && userId && mayStore(result) && !savedToday) {
          try {
            const { error: insertError } = await supabase.from("analyses").insert({
              repo_url:         repoUrl,
              repo_name:        `${result.owner}/${result.repo}`.toLowerCase(),
              commit_sha:       result.branch,
              analysis_version: ANALYSIS_VERSION,
              result_json:      result,
              user_id:          userId,
            });
            if (insertError) {
              console.error("[analyze] DB insert error:", insertError.message);
            }
          } catch (err) {
            console.error("[analyze] DB insert threw:", err);
          }

          // Only run RAG storage for fresh (non-cached) analyses
          if (!result.cached) {
            try {
              await processAndStoreCodebase(
                supabase,
                repoUrl!,
                result.fileContents ?? [],
              );
            } catch (err) {
              console.error("[analyze] RAG storage failed:", err);
            }
          }
        }

        // For anonymous users, only insert if result is fresh (original behavior),
        // and not on a repeat: the first run today already saved and embedded it.
        if (!isLocal && !userId && !result.cached && !repeat && mayStore(result)) {
          try {
            const { error: insertError } = await supabase.from("analyses").insert({
              repo_url:         repoUrl,
              repo_name:        `${result.owner}/${result.repo}`.toLowerCase(),
              commit_sha:       result.branch,
              analysis_version: ANALYSIS_VERSION,
              result_json:      result,
              user_id:          null,
            });
            if (insertError) {
              console.error("[analyze] DB insert error (anon):", insertError.message);
            }
          } catch (err) {
            console.error("[analyze] DB insert threw (anon):", err);
          }

          try {
            await processAndStoreCodebase(
              supabase,
              repoUrl!,
              result.fileContents ?? [],
            );
          } catch (err) {
            console.error("[analyze] RAG storage failed:", err);
          }
        }

        // The AI summary streams from /api/ai next. This autopsy passed the
        // limits above, so it carries a pass for that one summary. Added after
        // the inserts so it never lands in the stored result.
        const aiTicket = isLocal
          ? undefined
          : issueAiTicket({ repoName: `${result.owner}/${result.repo}`, commitSha: result.branch, userId, isPrivate: result.isPrivate });
        safe.send(aiTicket ? { ...result, aiTicket } : result);
        safe.close();

      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown error";

        if (err instanceof GitHubAuthError || message === "REQUIRE_GITHUB_AUTH") {
          safe.sendError("REQUIRE_GITHUB_AUTH", { message: "GitHub auth required." });
        } else if (message === "Repository not found or you do not have access" && isGitHubAppConfigured()) {
          safe.sendError(INSTALL_APP_MESSAGE, { code: "INSTALL_APP" });
        } else if (err instanceof PipelineError) {
          safe.sendError(message, { code: err.code });
        } else {
          safe.sendError(message);
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type":  "application/json",
      "Cache-Control": "no-cache",
      "Connection":    "keep-alive",
    },
  });
}