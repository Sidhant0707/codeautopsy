// lib/github/snapshot.ts
//
// Downloads a whole repository at one commit with a single GitHub API call
// (the tarball endpoint) instead of one Contents API call per file.
// Every path is listed; only the files `wantContent` accepts are kept in memory.

import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import { readTar } from "@/lib/github/tar";

export interface SnapshotFile {
  path: string;
  content: string;
}

export interface SnapshotEntry {
  path: string;
  size: number;
}

export interface SnapshotLimits {
  /** Abort if the compressed download exceeds this many bytes. */
  maxDownloadBytes: number;
  /** Stop keeping file contents after this many files (paths are still listed). */
  maxFiles: number;
  /** Stop keeping file contents after this many bytes in total. */
  maxContentBytes: number;
  /** Abort the whole download after this long. */
  timeoutMs: number;
}

export const DEFAULT_SNAPSHOT_LIMITS: SnapshotLimits = {
  maxDownloadBytes: 60_000_000,
  maxFiles: 2_500,
  maxContentBytes: 20_000_000,
  timeoutMs: 25_000,
};

export interface RepoSnapshot {
  /** Every regular file in the repo (paths without GitHub's top folder). */
  entries: SnapshotEntry[];
  /** Contents of the files that were wanted, until a limit was reached. */
  files: SnapshotFile[];
  /** True if some wanted files were left out because of maxFiles/maxContentBytes. */
  truncated: boolean;
}

export class SnapshotError extends Error {
  constructor(
    message: string,
    public readonly reason: "http" | "too_large" | "timeout" | "parse",
  ) {
    super(message);
    this.name = "SnapshotError";
  }
}

async function* limitBytes(
  source: AsyncIterable<Buffer>,
  max: number,
): AsyncGenerator<Buffer> {
  let total = 0;
  for await (const chunk of source) {
    total += chunk.length;
    if (total > max) {
      throw new SnapshotError(`Repository archive is larger than ${max} bytes`, "too_large");
    }
    yield chunk;
  }
}

/** Removes the "<owner>-<repo>-<sha>/" folder GitHub puts at the top of archives. */
export function stripArchiveRoot(path: string): string {
  const slash = path.indexOf("/");
  return slash === -1 ? "" : path.slice(slash + 1);
}

/**
 * Reads a gzipped tar stream into a RepoSnapshot. Exported separately from
 * fetchRepoSnapshot so it can be tested without the network.
 */
export async function readSnapshotFromGzip(
  gzipped: AsyncIterable<Buffer>,
  wantContent: (path: string, size: number) => boolean,
  limits: Pick<SnapshotLimits, "maxDownloadBytes" | "maxFiles" | "maxContentBytes">,
): Promise<RepoSnapshot> {
  const entries: SnapshotEntry[] = [];
  const files: SnapshotFile[] = [];
  let contentBytes = 0;
  let truncated = false;

  const gunzip = createGunzip();
  const pump = pipeline(Readable.from(limitBytes(gzipped, limits.maxDownloadBytes)), gunzip);
  // Errors surface through the gunzip iterator below; avoid an unhandled rejection.
  pump.catch(() => {});

  try {
    await readTar(gunzip, {
      onEntry: (entry) => {
        if (entry.type !== "file") return;
        const path = stripArchiveRoot(entry.path);
        if (path) entries.push({ path, size: entry.size });
      },
      wantContent: (entry) => {
        const path = stripArchiveRoot(entry.path);
        if (!path || !wantContent(path, entry.size)) return false;
        if (files.length >= limits.maxFiles || contentBytes + entry.size > limits.maxContentBytes) {
          truncated = true;
          return false;
        }
        contentBytes += entry.size;
        return true;
      },
      onFile: (entry, content) => {
        files.push({ path: stripArchiveRoot(entry.path), content: content.toString("utf8") });
      },
    });
  } catch (err) {
    gunzip.destroy();
    if (err instanceof SnapshotError) throw err;
    throw new SnapshotError(
      `Could not read repository archive: ${err instanceof Error ? err.message : String(err)}`,
      "parse",
    );
  }

  await pump.catch((err) => {
    if (err instanceof SnapshotError) throw err;
  });

  return { entries, files, truncated };
}

/**
 * Downloads owner/repo at `ref` (ideally a commit SHA) and returns its files.
 * Throws SnapshotError so callers can fall back to per-file fetching.
 */
export async function fetchRepoSnapshot(params: {
  owner: string;
  repo: string;
  ref: string;
  token?: string;
  wantContent: (path: string, size: number) => boolean;
  limits?: Partial<SnapshotLimits>;
}): Promise<RepoSnapshot> {
  const limits = { ...DEFAULT_SNAPSHOT_LIMITS, ...params.limits };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limits.timeoutMs);

  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (params.token) headers.Authorization = `Bearer ${params.token}`;

    const url = `https://api.github.com/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(
      params.repo,
    )}/tarball/${encodeURIComponent(params.ref)}`;

    // GitHub answers with a redirect to codeload.github.com; fetch follows it
    // and drops the Authorization header on the cross-origin hop.
    const res = await fetch(url, { headers, redirect: "follow", signal: controller.signal, cache: "no-store" });
    if (!res.ok || !res.body) {
      throw new SnapshotError(`Tarball request failed with ${res.status}`, "http");
    }

    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > limits.maxDownloadBytes) {
      throw new SnapshotError(`Repository archive is ${declared} bytes`, "too_large");
    }

    const body = Readable.fromWeb(res.body as unknown as NodeWebReadableStream<Uint8Array>);
    return await readSnapshotFromGzip(body as AsyncIterable<Buffer>, params.wantContent, limits);
  } catch (err) {
    if (controller.signal.aborted) {
      throw new SnapshotError(`Tarball download took longer than ${limits.timeoutMs} ms`, "timeout");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
