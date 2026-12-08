// app/api/live/start/route.ts
// Live X-ray: starts a sandbox that builds and runs the repository, with tracing.
//   GET  → is Live X-ray available on this server?
//   POST → { owner, repo, commitSha? } → LiveSession

import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { createClient } from "@/lib/supabase-server";
import { isAdmin } from "@/lib/usage";
import { githubUserIdOf, resolveRepoAccess } from "@/lib/github/repo-access";
import { fetchLatestCommitSha } from "@/lib/github";
import { allowanceFor, disabledMessage, freeRunsPerDay, liveSettings } from "@/lib/live/config";
import {
  clearActive,
  consumeFreeRun,
  consumeRun,
  getActive,
  getFreeRunsUsed,
  getRunsUsed,
  refundFreeRun,
  refundRun,
  setActive,
} from "@/lib/live/quota";
import { startSandbox, stopSandbox } from "@/lib/live/providers";
import type { LiveSession } from "@/lib/live/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/i;

function json(status: number, body: unknown) {
  return NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
}

/**
 * Archive URL the sandbox downloads. Public repos use codeload directly. For
 * private repos GitHub answers the API request with a redirect to a short-lived
 * download link, so the GitHub App token itself never enters the sandbox.
 */
async function resolveTarballUrl(owner: string, repo: string, sha: string, privateToken?: string): Promise<string> {
  if (!privateToken) return `https://codeload.github.com/${owner}/${repo}/tar.gz/${sha}`;
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/tarball/${sha}`, {
    headers: { Authorization: `Bearer ${privateToken}`, Accept: "application/vnd.github+json", "User-Agent": "CodeAutopsy" },
    redirect: "manual",
    cache: "no-store",
  });
  const location = res.headers.get("location");
  if (res.status >= 300 && res.status < 400 && location) return location;
  throw new Error(`GitHub didn't return a download link (HTTP ${res.status})`);
}

export async function GET() {
  const s = liveSettings();
  // The visitor's own allowance, so the intro shows what they can actually run.
  const freeRunsUsedSitewide = await getFreeRunsUsed().catch(() => 0);
  let who = { signedIn: false, isPro: false, isAdmin: false, used: 0, freeRunsUsedSitewide };
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user) {
      const { data: profile } = await supabase.from("profiles").select("plan_tier").eq("id", user.id).single();
      const used = await getRunsUsed(user.id).catch(() => 0);
      who = { signedIn: true, isPro: profile?.plan_tier === "pro", isAdmin: isAdmin(user.email), used, freeRunsUsedSitewide };
    }
  } catch {
    /* treat as signed out */
  }
  const minutes = (ms: number) => Math.round(ms / 60_000);
  return json(200, {
    enabled: s.provider !== "none",
    provider: s.provider,
    message: disabledMessage(s.provider),
    you: allowanceFor(who, s),
    plans: {
      free: { runsPerDay: freeRunsPerDay(s), maxSessionMinutes: minutes(s.maxSessionMsFree) },
      pro: { runsPerDay: s.runsPerDayPro, maxSessionMinutes: minutes(s.maxSessionMsPro) },
    },
  });
}

export async function POST(req: NextRequest) {
  const settings = liveSettings();
  if (settings.provider === "none") return json(503, { error: "LIVE_DISABLED", message: disabledMessage("none") });

  let body: { owner?: unknown; repo?: unknown; commitSha?: unknown };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "BAD_REQUEST", message: "Invalid JSON body." });
  }
  const owner = String(body.owner ?? "");
  const repo = String(body.repo ?? "");
  const requestedSha = body.commitSha ? String(body.commitSha) : "";
  if (!NAME.test(owner) || !NAME.test(repo)) return json(400, { error: "BAD_REQUEST", message: "Invalid repository name." });
  if (requestedSha && !SHA.test(requestedSha)) return json(400, { error: "BAD_REQUEST", message: "Invalid commit SHA." });

  // Running code costs sandbox time, so it needs an account.
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return json(401, { error: "SIGN_IN_REQUIRED", message: "Sign in to run repositories in a sandbox." });
  const admin = isAdmin(user.email);
  const { data: profile } = await supabase.from("profiles").select("plan_tier").eq("id", user.id).single();
  const isPro = profile?.plan_tier === "pro";
  let userToken: string | undefined;
  if (user.app_metadata?.provider === "github") {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    userToken = session?.provider_token ?? undefined;
  }

  // Same access rules as analysis: private repos only through the GitHub App.
  const access = await resolveRepoAccess(owner, repo, { githubUserId: githubUserIdOf(user), isPro, isAdmin: admin, userToken });
  if (!access.ok) return json(access.status, { error: access.code, message: access.message });

  const commitSha = requestedSha || (await fetchLatestCommitSha(owner, repo, "HEAD", access.token));
  if (!commitSha) return json(404, { error: "NOT_FOUND", message: "Couldn't find this repository's latest commit." });

  // The day each run was counted on, so a start that fails for a reason that isn't
  // the user's gives back exactly what this request took.
  let userRunDay: string | null = null;
  let freeRunDay: string | null = null;
  const giveBack = async () => {
    if (userRunDay) await refundRun(user.id, userRunDay).catch(() => {});
    if (freeRunDay) await refundFreeRun(freeRunDay).catch(() => {});
  };
  if (!admin) {
    const quota = await consumeRun(user.id, isPro ? settings.runsPerDayPro : freeRunsPerDay(settings));
    if (!quota.ok) {
      if (quota.limit === 0) {
        return json(403, { error: "LIVE_PRO_ONLY", message: "Running repositories is part of the Specialist plan." });
      }
      const runs = quota.limit === 1 ? "run" : `${quota.limit} runs`;
      return json(429, {
        error: "LIVE_LIMIT",
        message: `You've used today's Live X-ray ${runs}. It resets at midnight UTC.${isPro ? "" : " The Specialist plan includes more."}`,
      });
    }
    userRunDay = quota.day;
    if (!isPro) {
      // Free runs also share one site-wide budget per UTC day, so a wave of new
      // sign-ups can't use up the sandbox credit. Specialist runs don't count.
      const pool = await consumeFreeRun(settings.runsPerDayFreeTotal);
      if (!pool.ok) {
        await giveBack();
        return json(429, {
          error: "LIVE_FREE_POOL",
          message:
            "Today's free Live X-ray runs are all used up. They reset at midnight UTC, and the recorded demo still works. Specialist runs aren't affected.",
        });
      }
      freeRunDay = pool.day;
    }
  }

  // One sandbox per user: starting a new one stops the previous one.
  const previous = await getActive(user.id);
  if (previous) {
    await stopSandbox(previous.provider, previous.sandboxId).catch(() => {});
    await clearActive(user.id, previous.sandboxId);
  }

  let tarballUrl: string;
  try {
    tarballUrl = await resolveTarballUrl(owner, repo, commitSha, access.isPrivate ? access.token : undefined);
  } catch (err) {
    await giveBack();
    return json(502, { error: "DOWNLOAD_FAILED", message: err instanceof Error ? err.message : "Couldn't get a download link." });
  }

  const maxSessionMs = admin || isPro ? settings.maxSessionMsPro : settings.maxSessionMsFree;
  const collectorToken = crypto.randomBytes(24).toString("hex");
  const origin = req.nextUrl.origin;

  try {
    const started = await startSandbox(settings, {
      owner,
      repo,
      commitSha,
      tarballUrl,
      collectorToken,
      parentOrigin: origin,
      userId: user.id,
      maxSessionMs,
      requestOrigin: origin,
    });
    const startedAt = Date.now();
    await setActive(user.id, { sandboxId: started.sandboxId, provider: started.provider, startedAt, maxSessionMs, repo: `${owner}/${repo}` });
    const session: LiveSession = {
      sandboxId: started.sandboxId,
      provider: started.provider,
      collectorUrl: started.collectorUrl,
      token: collectorToken,
      hostPattern: started.hostPattern,
      https: started.https,
      owner,
      repo,
      commitSha,
      startedAt,
      expiresAt: startedAt + settings.idleTimeoutMs,
      maxSessionMs,
    };
    return json(200, session);
  } catch (err) {
    console.error("[live] sandbox start failed:", err instanceof Error ? err.message : err);
    await giveBack();
    const note = userRunDay ? " This run wasn't counted." : "";
    const message = err instanceof Error ? err.message : String(err);
    // E2B refuses new sandboxes once the plan's concurrent limit is reached.
    if (/ratelimit/i.test(err instanceof Error ? err.name : "") || /concurren|rate.?limit|too many/i.test(message)) {
      return json(503, { error: "LIVE_BUSY", message: `Live X-ray is at capacity right now. Try again in a few minutes.${note}` });
    }
    return json(502, { error: "SANDBOX_FAILED", message: `Couldn't start a sandbox: ${message}.${note}` });
  }
}
