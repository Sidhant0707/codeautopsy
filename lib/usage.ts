// lib/usage.ts

import { SupabaseClient } from "@supabase/supabase-js";
import {
  ADMIN_EMAILS,
  FREE_DAILY_LIMIT,
  PRO_DAILY_LIMIT,
  FREE_DIAGNOSTIC_LIMIT,
  PRO_DIAGNOSTIC_LIMIT,
} from "@/lib/constants";

export function isAdmin(userEmail?: string): boolean {
  return !!userEmail && ADMIN_EMAILS.includes(userEmail);
}

// The AI summary comes with each autopsy, under the autopsy limits (see
// lib/ai-ticket.ts); this only keeps a record of who used it.
export async function insertAiUsage(
  supabase: SupabaseClient,
  userId: string,
  repoUrl: string
): Promise<void> {
  const { error } = await supabase
    .from("ai_usage")
    .insert({ user_id: userId, repo_url: repoUrl });

  if (error) console.error("[ai-usage] Error inserting usage:", error.message);
}

function startOfUtcDay(now = new Date()): string {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

/**
 * What a signed-in user has used today (since midnight UTC). A repository counts
 * once a day however often it's re-run or reloaded, as the pricing FAQ says
 * ("each unique repository analysis request counts as one autopsy"), and so does
 * each pull request. `commits` holds "owner/repo@sha" for the snapshots already saved.
 */
export interface TodaysUsage {
  items: Set<string>;
  commits: Set<string>;
}

export async function getTodaysUsage(
  supabase: SupabaseClient,
  userId: string,
  now = new Date(),
): Promise<TodaysUsage> {
  const since = startOfUtcDay(now);
  const [repos, prs] = await Promise.all([
    supabase.from("analyses").select("repo_name, commit_sha").eq("user_id", userId).gte("created_at", since).limit(2000),
    supabase.from("pr_analyses").select("repo_name, pr_number").eq("user_id", userId).gte("created_at", since).limit(2000),
  ]);
  if (repos.error) console.error("Error checking repo usage:", repos.error);
  if (prs.error) console.error("Error checking PR usage:", prs.error);

  const items = new Set<string>();
  const commits = new Set<string>();
  for (const r of (repos.data ?? []) as { repo_name: string | null; commit_sha: string | null }[]) {
    const name = String(r.repo_name ?? "").toLowerCase();
    if (!name) continue;
    items.add(`repo:${name}`);
    if (r.commit_sha) commits.add(`${name}@${r.commit_sha}`);
  }
  for (const r of (prs.data ?? []) as { repo_name: string | null; pr_number: number | string | null }[]) {
    items.add(`pr:${String(r.repo_name ?? "").toLowerCase()}#${r.pr_number}`);
  }
  return { items, commits };
}

/** Autopsies used today: distinct repos and PRs, not rows. */
export async function getUsageCount(
  supabase: SupabaseClient,
  userId: string
): Promise<number> {
  return (await getTodaysUsage(supabase, userId)).items.size;
}

export interface AutopsyCheck {
  allowed: boolean;
  /** This repo (or PR) was already counted today, so this run doesn't count again. */
  repeat: boolean;
  used: number;
  limit: number;
  today: TodaysUsage | null;
}

/**
 * Whether a signed-in user may run this autopsy. `item` is the repo ("owner/repo")
 * or PR ("owner/repo#12") about to run: one already counted today is a repeat and
 * always allowed (the reload cap in /api/analyze still applies).
 */
export async function checkAutopsyLimit(
  supabase: SupabaseClient,
  userId: string,
  userEmail: string | undefined,
  item?: { repo?: string | null; pr?: string | null },
): Promise<AutopsyCheck> {
  if (isAdmin(userEmail)) {
    return { allowed: true, repeat: false, used: 0, limit: PRO_DAILY_LIMIT, today: null };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("plan_tier")
    .eq("id", userId)
    .single();

  const isPro = profile?.plan_tier === "pro";
  const limit = isPro ? PRO_DAILY_LIMIT : FREE_DAILY_LIMIT;
  const today = await getTodaysUsage(supabase, userId);
  const key = item?.repo ? `repo:${item.repo.toLowerCase()}` : item?.pr ? `pr:${item.pr.toLowerCase()}` : null;
  const repeat = !!key && today.items.has(key);
  const used = today.items.size;
  return { allowed: repeat || used < limit, repeat, used, limit, today };
}

/** Whether the user has autopsies left today (for features gated on the daily limit). */
export async function checkUsageLimit(
  supabase: SupabaseClient,
  userId: string,
  userEmail?: string
): Promise<boolean> {
  return (await checkAutopsyLimit(supabase, userId, userEmail)).allowed;
}

// ── Repeats for signed-out visitors and unsaved runs ─────────────────────────
// Signed-out visitors have no rows to count, and private repos' results aren't
// saved, so a short-lived Redis marker records "this visitor already ran this
// repo today" for the daily limiters.

interface MarkerStore {
  exists(key: string): Promise<number>;
  set(key: string, value: string, opts: { ex: number }): Promise<unknown>;
}

function repeatKey(visitor: string, repo: string, now: Date): string {
  return `autopsy-seen:${now.toISOString().slice(0, 10)}:${visitor}:${repo.toLowerCase()}`;
}

/** Whether `visitor` (a user id or an IP) already ran this repo today (UTC). False if Redis can't be reached. */
export async function ranToday(store: MarkerStore, visitor: string, repo: string, now = new Date()): Promise<boolean> {
  try {
    return (await store.exists(repeatKey(visitor, repo, now))) > 0;
  } catch (err) {
    console.error("[usage] Couldn't read the repeat marker:", err);
    return false;
  }
}

/** Records that `visitor` ran this repo today; it lasts until shortly after midnight UTC. */
export async function markRanToday(store: MarkerStore, visitor: string, repo: string, now = new Date()): Promise<void> {
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  const ex = Math.ceil((next.getTime() - now.getTime()) / 1000) + 3600;
  try {
    await store.set(repeatKey(visitor, repo, now), "1", { ex });
  } catch (err) {
    console.error("[usage] Couldn't save the repeat marker:", err);
  }
}

export async function getDiagnosticCount(
  supabase: SupabaseClient,
  userId: string
): Promise<number> {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const startOfDay = today.toISOString();

  const { count, error } = await supabase
    .from("debug_analyses")
    .select("*", { count: "exact", head: true })
    .eq("user_id", userId)
    .gte("created_at", startOfDay);

  if (error) console.error("Error checking diagnostic usage:", error);
  return count ?? 0;
}

export async function checkDiagnosticLimit(
  supabase: SupabaseClient,
  userId: string,
  userEmail?: string
): Promise<{ allowed: boolean; used: number; limit: number }> {
  if (isAdmin(userEmail)) {
    return { allowed: true, used: 0, limit: PRO_DIAGNOSTIC_LIMIT };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("plan_tier")
    .eq("id", userId)
    .single();

  const isPro  = profile?.plan_tier === "pro";
  const limit  = isPro ? PRO_DIAGNOSTIC_LIMIT : FREE_DIAGNOSTIC_LIMIT;
  const used   = await getDiagnosticCount(supabase, userId);
  return { allowed: used < limit, used, limit };
}