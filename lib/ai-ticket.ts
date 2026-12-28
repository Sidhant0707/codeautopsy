// lib/ai-ticket.ts
//
// The AI summary is part of an autopsy, so it follows the autopsy's limits
// (3 a day signed out, 5 a day free, 100 a day on Specialist), which
// /api/analyze already enforces. /api/analyze hands out this pass with each
// result, and /api/ai only answers for a repo and commit that hold one. That
// keeps /api/ai from being used as a free LLM endpoint on its own.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface AiTicket {
  /** owner/repo, lower case */
  r: string;
  /** Commit SHA of the analysed snapshot */
  c: string;
  /** Signed-in user it was issued to, or null for a signed-out visitor */
  u: string | null;
  /** Expiry, ms since the epoch */
  exp: number;
  /** Ticket id, to count its uses */
  j: string;
  /** A public repo, so its summary may be shared with anyone analysing the same commit */
  pub?: boolean;
}

/** Long enough to read the page and reload once; a new autopsy gets a new pass. */
export const AI_TICKET_TTL_MS = 30 * 60 * 1000;
/** One summary, plus one retry if the stream was cut off. */
export const AI_TICKET_MAX_USES = 2;

function secret(): string {
  const own = process.env.AI_TICKET_SECRET;
  if (own) return own;
  // No extra setting to add: derive a key of its own from a server secret that is always set.
  const base = process.env.SUPABASE_SERVICE_KEY;
  if (!base) throw new Error("Set AI_TICKET_SECRET (or SUPABASE_SERVICE_KEY) to sign AI passes.");
  return createHmac("sha256", base).update("codeautopsy:ai-ticket:v1").digest("hex");
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

export function issueAiTicket(
  { repoName, commitSha, userId, isPrivate }: { repoName: string; commitSha: string; userId?: string | null; isPrivate?: boolean },
  now = Date.now(),
): string {
  const ticket: AiTicket = {
    r: repoName.toLowerCase(),
    c: commitSha,
    u: userId ?? null,
    exp: now + AI_TICKET_TTL_MS,
    j: randomBytes(12).toString("base64url"),
    // Only when the analysis said so: unknown counts as private.
    pub: isPrivate === false,
  };
  const payload = Buffer.from(JSON.stringify(ticket)).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/** The pass if it was signed here and hasn't expired, otherwise null. */
export function readAiTicket(token: unknown, now = Date.now()): AiTicket | null {
  if (typeof token !== "string" || token.length > 1000) return null;
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const t = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as AiTicket;
    if (typeof t.r !== "string" || typeof t.c !== "string" || typeof t.j !== "string") return null;
    if (typeof t.exp !== "number" || t.exp <= now) return null;
    return t;
  } catch {
    return null;
  }
}

/**
 * Where a public repo's summary is kept for everyone, by repo and commit. The same
 * snapshot gets the same summary, so a reload or another visitor costs no LLM call.
 * Private repos get null: their summaries stay on the user's own analysis row.
 */
export function sharedSummaryKey(t: AiTicket): string | null {
  return t.pub === true ? `ai-summary:v1:${t.r}:${t.c}` : null;
}

/** How long a shared summary is kept. */
export const SHARED_SUMMARY_TTL_S = 30 * 24 * 3600;

/** Whether the pass covers this request: same repo and commit, and the same user if it was issued to one. */
export function ticketCovers(
  t: AiTicket,
  { repoName, commitSha, userId }: { repoName: unknown; commitSha: unknown; userId?: string | null },
): boolean {
  if (typeof repoName !== "string" || typeof commitSha !== "string") return false;
  if (t.r !== repoName.toLowerCase() || t.c !== commitSha) return false;
  return t.u === null || t.u === (userId ?? null);
}
