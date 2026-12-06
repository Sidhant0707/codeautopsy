// lib/github/app.ts
//
// GitHub App authentication without extra dependencies:
//   app JWT (RS256, signed with the app's private key)
//     → installation for a repo
//     → short-lived installation token, read-only and limited to that repo.
//
// Env:
//   GITHUB_APP_ID            numeric App ID
//   GITHUB_APP_PRIVATE_KEY   the .pem contents (real newlines, "\n" escapes, or base64)
//   NEXT_PUBLIC_GITHUB_APP_SLUG  the app's URL name, for "Install" links

import { createSign } from "node:crypto";

const API = "https://api.github.com";
const API_VERSION = "2022-11-28";

export function isGitHubAppConfigured(): boolean {
  return Boolean(process.env.GITHUB_APP_ID && process.env.GITHUB_APP_PRIVATE_KEY);
}

export function githubAppInstallUrl(): string | null {
  const slug = process.env.NEXT_PUBLIC_GITHUB_APP_SLUG;
  return slug ? `https://github.com/apps/${slug}/installations/new` : null;
}

/** Accepts the PEM as pasted, with "\n" escapes, or base64-encoded. */
export function normalizePrivateKey(raw: string): string {
  let key = raw.trim();
  if (!key.includes("-----BEGIN")) {
    try {
      key = Buffer.from(key, "base64").toString("utf8").trim();
    } catch {
      // fall through: createSign will report an invalid key
    }
  }
  return key.replace(/\\n/g, "\n").trim();
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/** Signs the app's JWT (valid 9 minutes; GitHub allows up to 10). */
export function createAppJwt(appId: string, privateKeyPem: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  // iat 60 s in the past tolerates clock drift, as GitHub recommends.
  const payload = base64url(JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 9 * 60, iss: appId }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${base64url(signer.sign(normalizePrivateKey(privateKeyPem)))}`;
}

function appHeaders(jwtOrToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${jwtOrToken}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": API_VERSION,
  };
}

function appJwt(): string {
  return createAppJwt(process.env.GITHUB_APP_ID!, process.env.GITHUB_APP_PRIVATE_KEY!);
}

// ─── Small in-memory caches (per serverless instance) ─────────────────────────

const installationCache = new Map<string, { id: number | null; until: number }>();
const tokenCache = new Map<string, { token: string; until: number }>();
const loginCache = new Map<string, { login: string; until: number }>();
const permissionCache = new Map<string, { permission: string; until: number }>();

/** Clears caches (tests). */
export function resetGitHubAppCaches(): void {
  installationCache.clear();
  tokenCache.clear();
  loginCache.clear();
  permissionCache.clear();
}

/** The app's installation id for owner/repo, or null if the app isn't installed there. */
export async function getRepoInstallationId(owner: string, repo: string): Promise<number | null> {
  const key = `${owner}/${repo}`.toLowerCase();
  const cached = installationCache.get(key);
  if (cached && cached.until > Date.now()) return cached.id;

  const res = await fetch(`${API}/repos/${owner}/${repo}/installation`, { headers: appHeaders(appJwt()), cache: "no-store" });
  let id: number | null = null;
  if (res.ok) id = Number((await res.json()).id) || null;
  else if (res.status !== 404) throw new Error(`GitHub App installation lookup failed: ${res.status}`);
  installationCache.set(key, { id, until: Date.now() + 5 * 60_000 });
  return id;
}

/**
 * A token for one repo, valid about an hour. Permissions are limited to what
 * we need: read code and metadata, and (for PR comments) write pull requests.
 */
export async function getInstallationToken(
  installationId: number,
  repo: string,
  permissions: Record<string, "read" | "write"> = { contents: "read", metadata: "read" },
): Promise<string> {
  const key = `${installationId}:${repo}:${JSON.stringify(permissions)}`;
  const cached = tokenCache.get(key);
  if (cached && cached.until > Date.now()) return cached.token;

  const res = await fetch(`${API}/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: { ...appHeaders(appJwt()), "Content-Type": "application/json" },
    body: JSON.stringify({ repositories: [repo], permissions }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`GitHub App token request failed: ${res.status}`);
  const data = (await res.json()) as { token?: unknown; expires_at?: string };
  if (typeof data.token !== "string") throw new Error("GitHub App token response had no token");
  // Reuse until 5 minutes before GitHub expires it.
  const expires = new Date(data.expires_at ?? 0).getTime() || Date.now() + 30 * 60_000;
  tokenCache.set(key, { token: data.token, until: expires - 5 * 60_000 });
  return data.token;
}

/** Current GitHub login for a numeric user id (logins can change; ids can't). */
export async function getLoginForUserId(githubUserId: string, token: string): Promise<string | null> {
  const cached = loginCache.get(githubUserId);
  if (cached && cached.until > Date.now()) return cached.login;
  const res = await fetch(`${API}/user/${encodeURIComponent(githubUserId)}`, { headers: appHeaders(token), cache: "no-store" });
  if (!res.ok) return null;
  const login = (await res.json()).login;
  if (typeof login !== "string") return null;
  loginCache.set(githubUserId, { login, until: Date.now() + 10 * 60_000 });
  return login;
}

/** The user's permission on the repo ("admin" | "write" | "read" | "none"…), via the installation token. */
export async function getUserRepoPermission(owner: string, repo: string, login: string, token: string): Promise<string> {
  const key = `${owner}/${repo}:${login}`.toLowerCase();
  const cached = permissionCache.get(key);
  if (cached && cached.until > Date.now()) return cached.permission;
  const res = await fetch(`${API}/repos/${owner}/${repo}/collaborators/${encodeURIComponent(login)}/permission`, {
    headers: appHeaders(token),
    cache: "no-store",
  });
  const permission = res.ok ? String((await res.json()).permission ?? "none") : "none";
  permissionCache.set(key, { permission, until: Date.now() + 5 * 60_000 });
  return permission;
}

/** Whether the repo is private, using a token that can see it. */
export async function isRepoPrivate(owner: string, repo: string, token: string): Promise<boolean> {
  const res = await fetch(`${API}/repos/${owner}/${repo}`, { headers: appHeaders(token), cache: "no-store" });
  if (!res.ok) throw new Error(`Repository lookup failed: ${res.status}`);
  return Boolean((await res.json()).private);
}
