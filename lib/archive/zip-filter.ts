import type JSZip from "jszip";

/**
 * Shared ZIP archive filtering, privacy protection & bounded extraction rules.
 *
 * Excludes build artifacts, binary assets, AND common secret-bearing files
 * (`.env` variants, private keys, certificates, credentials, token stores)
 * before opening an entry stream or submitting any source files.
 *
 * Note: filename filtering cannot guarantee removal of secrets embedded inside
 * regular source code files; keep the user warning visible.
 */

export const MAX_ZIP_SIZE_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_FILES_SENT = 40;
export const MAX_SINGLE_FILE_BYTES = 512 * 1024; // 512 KB decompressed text cap per file
export const MAX_TOTAL_EXTRACTED_BYTES = 8 * 1024 * 1024; // 8 MB total extracted text budget
export const MAX_EXTRACT_CONCURRENCY = 4;
export const MAX_CANDIDATE_POOL = 80; // Bounded pre-sort candidate pool to skip empty files without inflating RAM

export const BLOCKED_DIRS = [
  "node_modules/",
  ".git/",
  ".next/",
  "dist/",
  "build/",
  "coverage/",
  "vendor/",
  ".ssh/",
  ".aws/",
  ".kube/",
] as const;

export const BLOCKED_EXTS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".ico",
  ".svg",
  ".webp",
  ".avif",
  ".mp4",
  ".webm",
  ".mov",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".lock",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".kdbx",
  ".ppk",
  ".crt",
  ".cer",
  ".der",
  ".secret",
] as const;

const SECRET_EXACT_NAMES = new Set([
  ".env",
  ".envrc",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".htpasswd",
  ".git-credentials",
  "credentials",
  "secrets",
  "secret",
  "kubeconfig",
  "config.secret",
  "master.key",
  "private.key",
  "server.key",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "authorized_keys",
  "token.json",
  "tokens.json",
]);

const SECRET_BASENAME_PATTERNS = [
  /^\.env(\..+)?$/i,
  /^.+\.env(\..+)?$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\..+)?$/i,
  /^service[-_]?account.*\.json$/i,
  // Matches credentials.json, credentials.ini, credentials.toml, credentials.prod.json, app-credentials.yaml, etc.
  /^(?:.*[-_.])?credentials?(?:[-_.].+)?\.(json|ya?ml|toml|ini|conf|cfg|env|properties|txt|xml)$/i,
  // Matches secrets.env, secrets.local.json, secrets.yaml, app_secret.toml, etc.
  /^(?:.*[-_.])?secrets?(?:[-_.].+)?\.(json|ya?ml|toml|ini|conf|cfg|env|properties|txt|xml)$/i,
  // Matches auth/access/refresh token stores like api-token.json, github.token.yaml
  /^(?:.*[-_.])?tokens?(?:[-_.].+)?\.(json|ya?ml|toml|ini|conf|cfg|env)$/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|der|crt|cer|secret)$/i,
];

const SECRET_DIR_SEGMENTS = new Set([".ssh", ".aws", ".kube", ".gnupg"]);

export type ZipFilterReason = "ok" | "blocked_dir" | "blocked_ext" | "secret";

export function normalizeZipPath(relativePath: string): string {
  return relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
}

/**
 * Classifies a ZIP entry path before opening the entry stream.
 * Returns `"secret"` for credential/env/key paths so callers can exclude
 * and count them safely without ever reading their contents into memory.
 */
export function classifyZipPath(relativePath: string): ZipFilterReason {
  const normalized = normalizeZipPath(relativePath);
  const lower = normalized.toLowerCase();
  const segments = lower.split("/").filter(Boolean);
  const basename = segments[segments.length - 1] ?? lower;

  if (segments.slice(0, -1).some((seg) => SECRET_DIR_SEGMENTS.has(seg))) {
    return "secret";
  }

  if (SECRET_EXACT_NAMES.has(basename)) {
    return "secret";
  }

  if (SECRET_BASENAME_PATTERNS.some((re) => re.test(basename))) {
    return "secret";
  }

  if (BLOCKED_DIRS.some((dir) => lower.includes(dir))) {
    return "blocked_dir";
  }

  if (BLOCKED_EXTS.some((ext) => lower.endsWith(ext))) {
    return "blocked_ext";
  }

  return "ok";
}

export function isSecretBearingPath(relativePath: string): boolean {
  return classifyZipPath(relativePath) === "secret";
}

export function isAllowedSourcePath(relativePath: string): boolean {
  return classifyZipPath(relativePath) === "ok";
}

export function prioritizeZipFiles<T extends { path: string }>(
  files: readonly T[],
  limit = MAX_ZIP_FILES_SENT,
): T[] {
  return [...files]
    .filter((f) => isAllowedSourcePath(f.path))
    .sort((a, b) => normalizeZipPath(a.path).split("/").length - normalizeZipPath(b.path).split("/").length)
    .slice(0, limit);
}

export interface BoundedExtractionResult {
  files: { path: string; content: string }[];
  secretSkipped: number;
  oversizedSkipped: number;
  extractedBytes: number;
  stoppedAtBudget: boolean;
}

type EntryRead = {
  bytes: number;
  text: string | null;
  oversized: boolean;
};

// JSZip 3.10.1 exposes internalStream on an entry but omits it from
// JSZipObject's declarations. Keep the checked adapter here. Do not fall
// back to async("string"), which materializes an entire entry before a check.
function readEntry(entry: JSZip.JSZipObject, limit: number): Promise<EntryRead> {
  if (!("internalStream" in entry) || typeof entry.internalStream !== "function") {
    throw new Error("This ZIP reader cannot safely stream files. Nothing was sent.");
  }
  const stream: JSZip.JSZipStreamHelper<Uint8Array> = entry.internalStream("uint8array");
  return new Promise((resolve) => {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let done = false;
    const parts: string[] = [];

    function finish(text: string | null, oversized = false) {
      if (done) return;
      done = true;
      parts.length = 0;
      resolve({ bytes, text, oversized });
    }

    stream.on("data", (chunk) => {
      // A synchronous inflate operation can still emit callbacks after pause.
      if (done) return;
      if (chunk.byteLength > limit - bytes) {
        bytes = limit;
        finish(null, true);
        stream.pause();
        return;
      }
      bytes += chunk.byteLength;
      try {
        parts.push(decoder.decode(chunk, { stream: true }));
      } catch {
        finish(null);
        stream.pause();
      }
    });
    stream.on("error", () => finish(null));
    stream.on("end", () => {
      if (done) return;
      try {
        parts.push(decoder.decode());
        finish(parts.join(""));
      } catch {
        finish(null);
      }
    });
    stream.resume();
  });
}

/** Reserve each reader's full allowance before starting a batch. Charge
 * discarded input too, and collect in archive order within each path depth.
 */
export async function extractZipEntriesBounded(
  entries: readonly JSZip.JSZipObject[],
  options: {
    maxFiles?: number;
    maxPool?: number;
    maxSingleFileBytes?: number;
    maxTotalBytes?: number;
    concurrency?: number;
  } = {},
): Promise<BoundedExtractionResult> {
  const maxFiles = options.maxFiles ?? MAX_ZIP_FILES_SENT;
  const maxPool = options.maxPool ?? MAX_CANDIDATE_POOL;
  const perFile = options.maxSingleFileBytes ?? MAX_SINGLE_FILE_BYTES;
  const total = options.maxTotalBytes ?? MAX_TOTAL_EXTRACTED_BYTES;
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? MAX_EXTRACT_CONCURRENCY));
  if (![maxFiles, maxPool, perFile, total, concurrency].every(
    (n) => Number.isSafeInteger(n) && n > 0,
  )) {
    throw new RangeError("Invalid ZIP extraction limits.");
  }

  let secretSkipped = 0;
  const eligible: JSZip.JSZipObject[] = [];
  for (const entry of entries) {
    if (entry.dir) continue;
    const reason = classifyZipPath(entry.name);
    if (reason === "secret") secretSkipped++;
    if (reason === "ok") eligible.push(entry);
  }

  const depth = (entry: JSZip.JSZipObject) => normalizeZipPath(entry.name).split("/").length;
  const pool = eligible.sort((a, b) => depth(a) - depth(b)).slice(0, maxPool);
  const files: BoundedExtractionResult["files"] = [];
  let remaining = total;
  let extractedBytes = 0;
  let oversizedSkipped = 0;
  let cursor = 0;
  while (cursor < pool.length && files.length < maxFiles && remaining > 0) {
    const limit = Math.min(perFile, remaining);
    const width = Math.min(concurrency, maxFiles - files.length, Math.floor(remaining / limit));
    const batch = pool.slice(cursor, cursor + width);
    cursor += batch.length;
    const results = await Promise.all(batch.map((entry) => readEntry(entry, limit)));
    for (const [index, result] of results.entries()) {
      remaining -= result.bytes;
      if (result.oversized) oversizedSkipped++;
      if (!result.text?.trim()) continue;
      extractedBytes += result.bytes;
      files.push({ path: batch[index].name, content: result.text });
    }
  }

  return { files, secretSkipped, oversizedSkipped, extractedBytes, stoppedAtBudget: remaining === 0 };
}
