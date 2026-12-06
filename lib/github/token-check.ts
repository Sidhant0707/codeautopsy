// lib/github/token-check.ts
//
// GitHub tokens expire or get revoked (fine-grained tokens always expire), and
// GitHub then answers every request with 401. Instead of failing on the first
// configured token, pick the first one GitHub still accepts and say which ones
// it rejected. Logs name where a token came from, never its value.

import { createHash } from "crypto";

const CHECK_TTL_MS = 10 * 60_000;
const verdicts = new Map<string, { accepted: boolean; at: number }>();

export interface TokenCandidate {
  token?: string | null;
  /** Where the token came from, e.g. "GITHUB_FALLBACK_TOKEN". */
  source: string;
}

export interface PickedToken {
  token?: string;
  source?: string;
  /** Sources GitHub rejected, in the order they were tried. */
  rejected: string[];
}

/** False only when GitHub rejects the token itself (401); network trouble counts as accepted. */
export async function isTokenAccepted(token: string): Promise<boolean> {
  const key = createHash("sha256").update(token).digest("hex");
  const hit = verdicts.get(key);
  if (hit && Date.now() - hit.at < CHECK_TTL_MS) return hit.accepted;
  let accepted = true;
  try {
    // /rate_limit doesn't count against the rate limit.
    const res = await fetch("https://api.github.com/rate_limit", {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "CodeAutopsy" },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    accepted = res.status !== 401;
  } catch {
    accepted = true;
  }
  verdicts.set(key, { accepted, at: Date.now() });
  return accepted;
}

export async function firstAcceptedToken(candidates: TokenCandidate[]): Promise<PickedToken> {
  const rejected: string[] = [];
  for (const c of candidates) {
    const token = c.token?.trim();
    if (!token) continue;
    if (await isTokenAccepted(token)) {
      if (rejected.length) console.warn(`[github] Using ${c.source}: GitHub rejected ${rejected.join(" and ")} (401 Bad credentials).`);
      return { token, source: c.source, rejected };
    }
    rejected.push(c.source);
  }
  if (rejected.length) console.error(`[github] GitHub rejected every token tried: ${rejected.join(", ")} (401 Bad credentials).`);
  return { rejected };
}

/** Message for when no token works: names the settings in development, stays generic in production. */
export function rejectedTokensMessage(rejected: string[]): string {
  if (process.env.NODE_ENV === "production") return "GitHub rejected CodeAutopsy's access token. Please try again later.";
  const signIn = rejected.includes(GITHUB_SIGN_IN) ? " If you signed in with GitHub, sign out and sign in again." : "";
  return `GitHub rejected ${rejected.join(", ")} (401 Bad credentials), so they have expired or been revoked. Put a new token in .env.local and restart the dev server.${signIn}`;
}

/** Label for the OAuth token from signing in with GitHub. */
export const GITHUB_SIGN_IN = "the GitHub sign-in token";

/** Forget cached verdicts (tests). */
export function clearTokenChecks(): void {
  verdicts.clear();
}
