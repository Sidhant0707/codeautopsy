/**
 * Pure GitHub repository URL validation for the Archive landing analyzer form.
 * Aligned with lib/github.ts `parseRepoUrl`, with strict host validation and
 * accessible inline error messages matching the approved Pass 6.2 / Phase 3 UX.
 */

export type GithubValidationResult =
  | {
      ok: true;
      owner: string;
      repo: string;
      normalizedUrl: string;
    }
  | {
      ok: false;
      error: string;
    };

const VALID_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Validates and normalizes a public/private GitHub repository URL.
 * Accepts `https://github.com/owner/repo`, `www.github.com/owner/repo`, optional
 * trailing slash or `.git`, and bare `github.com/owner/repo` inputs.
 */
export function validateGithubRepoUrl(raw: string): GithubValidationResult {
  const value = raw.trim();
  if (!value) {
    return { ok: false, error: "Enter a public GitHub repository URL." };
  }

  let parsed: URL;
  try {
    const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: "Enter a valid github.com repository URL." };
  }

  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "Enter a valid github.com repository URL." };
  }

  if (host !== "github.com" && host !== "www.github.com") {
    return { ok: false, error: "Enter a valid github.com repository URL." };
  }

  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    return {
      ok: false,
      error: "Add the owner and repository name after github.com/.",
    };
  }
  if (segments.length === 1) {
    return { ok: false, error: "Add the repository name after the owner." };
  }

  const owner = segments[0];
  const rawRepo = segments[1].replace(/\.git$/i, "");

  if (!rawRepo) {
    return { ok: false, error: "Add the repository name after the owner." };
  }

  if (
    !VALID_SEGMENT_RE.test(owner) ||
    !VALID_SEGMENT_RE.test(rawRepo) ||
    owner === "." ||
    owner === ".." ||
    rawRepo === "." ||
    rawRepo === ".."
  ) {
    return { ok: false, error: "Enter a valid github.com repository URL." };
  }

  return {
    ok: true,
    owner,
    repo: rawRepo,
    normalizedUrl: `https://github.com/${owner}/${rawRepo}`,
  };
}
