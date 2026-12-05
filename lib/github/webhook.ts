import { createHmac, timingSafeEqual } from "node:crypto";

// Validates GitHub's X-Hub-Signature-256 header against the raw request body.
export function isValidSignature(
  rawBody: string,
  signature: string | null,
  secret: string,
): boolean {
  if (!signature) return false;
  const expected = Buffer.from(
    `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`,
  );
  const received = Buffer.from(signature);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

// Builds the API URL ourselves: our token must never go to a URL from a payload.
export function pullRequestApiUrl(
  owner: unknown,
  repo: unknown,
  prNumber: unknown,
): string | null {
  const name = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
  if (typeof owner !== "string" || !name.test(owner)) return null;
  if (typeof repo !== "string" || !name.test(repo)) return null;
  if (!Number.isInteger(prNumber) || (prNumber as number) <= 0) return null;
  return `https://api.github.com/repos/${owner}/${repo}/pulls/${prNumber}`;
}
