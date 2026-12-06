// lib/github/repo-access.ts
//
// Decides which GitHub token may be used to read a repository for a given
// CodeAutopsy user. Private repos are read through the CodeAutopsy GitHub App,
// and only for signed-in users whose GitHub account can see the repo.

import type { User } from "@supabase/supabase-js";
import {
  getInstallationToken,
  getLoginForUserId,
  getRepoInstallationId,
  getUserRepoPermission,
  githubAppInstallUrl,
  isGitHubAppConfigured,
  isRepoPrivate,
} from "@/lib/github/app";

/** Private repositories are a Specialist (Pro) feature, as on the pricing page. */
export const PRIVATE_REPOS_REQUIRE_PRO = true;

export interface AccessUser {
  /** Numeric GitHub user id from the user's GitHub identity (not user-editable metadata). */
  githubUserId?: string;
  isPro: boolean;
  isAdmin: boolean;
  /** OAuth token from signing in with GitHub, if any (only reads public repos). */
  userToken?: string;
}

export type RepoAccess =
  | { ok: true; token?: string; via: "app" | "user" | "fallback"; isPrivate: boolean | null }
  | {
      ok: false;
      code: "SIGN_IN_WITH_GITHUB" | "NO_REPO_ACCESS" | "PRO_REQUIRED";
      message: string;
      status: number;
    };

const READ_PERMISSIONS = new Set(["admin", "maintain", "write", "triage", "read"]);

/**
 * GitHub user id from Supabase's identity record. `user_metadata` is NOT used:
 * users can edit it themselves, so it can't prove who they are on GitHub.
 */
export function githubUserIdOf(user: Pick<User, "identities"> | null | undefined): string | undefined {
  const identity = user?.identities?.find((i) => i.provider === "github");
  if (!identity) return undefined;
  const data = (identity.identity_data ?? {}) as Record<string, unknown>;
  const id = data.provider_id ?? data.sub ?? identity.id;
  return typeof id === "string" && /^\d+$/.test(id) ? id : undefined;
}

export const INSTALL_APP_MESSAGE =
  "This repository is private or not visible to CodeAutopsy. Install the CodeAutopsy GitHub App on it to analyze private repositories.";

export async function resolveRepoAccess(owner: string, repo: string, user: AccessUser): Promise<RepoAccess> {
  if (isGitHubAppConfigured()) {
    try {
      const installationId = await getRepoInstallationId(owner, repo);
      if (installationId) {
        const token = await getInstallationToken(installationId, repo);
        if (!(await isRepoPrivate(owner, repo, token))) {
          return { ok: true, token, via: "app", isPrivate: false };
        }
        if (!user.githubUserId) {
          return {
            ok: false,
            code: "SIGN_IN_WITH_GITHUB",
            status: 401,
            // Worded so it doesn't confirm that a private repo exists.
            message: "Sign in with GitHub to analyze private repositories.",
          };
        }
        const login = await getLoginForUserId(user.githubUserId, token);
        const permission = login ? await getUserRepoPermission(owner, repo, login, token) : "none";
        if (!READ_PERMISSIONS.has(permission)) {
          return {
            ok: false,
            code: "NO_REPO_ACCESS",
            status: 403,
            message: "This repository is private or not visible to your GitHub account.",
          };
        }
        if (PRIVATE_REPOS_REQUIRE_PRO && !user.isPro && !user.isAdmin) {
          return {
            ok: false,
            code: "PRO_REQUIRED",
            status: 402,
            message: "Private repositories are part of the Specialist plan.",
          };
        }
        return { ok: true, token, via: "app", isPrivate: true };
      }
    } catch (err) {
      // GitHub App hiccup: public repos still work with the usual tokens.
      console.warn("[repo-access] GitHub App check failed:", err instanceof Error ? err.message : err);
    }
  }

  const token = user.userToken ?? process.env.GITHUB_FALLBACK_TOKEN ?? process.env.GITHUB_TOKEN;
  return { ok: true, token, via: user.userToken ? "user" : "fallback", isPrivate: null };
}

export { githubAppInstallUrl, isGitHubAppConfigured };
