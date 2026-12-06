// lib/github/tar.ts
//
// Minimal streaming reader for the tar archives GitHub serves from
// GET /repos/{owner}/{repo}/tarball/{ref}. Those archives are produced by
// `git archive`, so we only need ustar headers plus the pax ("x" / "g") and
// GNU long-name ("L") extensions. Files we don't want are skipped without
// being buffered, so memory stays proportional to the files we keep.

export interface TarEntry {
  /** Path inside the archive, exactly as stored (GitHub adds a top folder). */
  path: string;
  size: number;
  /** "file" for regular files; everything else is reported but has no content. */
  type: "file" | "directory" | "symlink" | "other";
}

export interface TarReadOptions {
  /** Return true to keep this file's bytes. Called once per regular file. */
  wantContent: (entry: TarEntry) => boolean;
  /** Called for every entry, kept or not (used to list all repo paths). */
  onEntry?: (entry: TarEntry) => void;
  /** Called with each kept file. Return false to stop reading early. */
  onFile: (entry: TarEntry, content: Buffer) => boolean | void;
}

const BLOCK = 512;

function readString(buf: Buffer, start: number, length: number): string {
  const slice = buf.subarray(start, start + length);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul === -1 ? slice.length : nul).toString("utf8");
}

function readSize(buf: Buffer): number {
  const field = buf.subarray(124, 136);
  // GNU base-256 encoding for files over 8 GB (never kept, but must be skipped).
  if (field[0] & 0x80) {
    let value = 0;
    for (let i = 1; i < field.length; i++) value = value * 256 + field[i];
    return value;
  }
  const text = readString(field, 0, field.length).trim();
  return text ? parseInt(text, 8) : 0;
}

function isZeroBlock(buf: Buffer): boolean {
  for (let i = 0; i < BLOCK; i++) if (buf[i] !== 0) return false;
  return true;
}

/** Parses pax records of the form "<len> key=value\n". */
export function parsePaxRecords(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let pos = 0;
  while (pos < data.length) {
    const space = data.indexOf(0x20, pos);
    if (space === -1) break;
    const len = parseInt(data.subarray(pos, space).toString("utf8"), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = data.subarray(space + 1, pos + len - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    pos += len;
  }
  return out;
}

function typeOf(flag: string): TarEntry["type"] {
  if (flag === "0" || flag === "\0" || flag === "" || flag === "7") return "file";
  if (flag === "5") return "directory";
  if (flag === "2" || flag === "1") return "symlink";
  return "other";
}

type State =
  | { kind: "header" }
  | {
      kind: "body";
      entry: TarEntry;
      flag: string;
      remaining: number; // bytes left including padding
      dataLeft: number; // bytes of real data left
      keep: boolean;
      chunks: Buffer[];
    }
  | { kind: "done" };

/**
 * Reads an uncompressed tar stream. Resolves with `stopped: true` if onFile
 * asked to stop early. Throws on malformed archives.
 */
export async function readTar(
  source: AsyncIterable<Uint8Array>,
  options: TarReadOptions,
): Promise<{ stopped: boolean }> {
  let pending: Buffer = Buffer.alloc(0);
  let state = { kind: "header" } as State;
  let paxPath: string | undefined;
  let paxSize: number | undefined;
  let longName: string | undefined;

  for await (const raw of source) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    let off = 0;

    while (state.kind !== "done") {
      if (state.kind === "header") {
        if (pending.length - off < BLOCK) break;
        const header = pending.subarray(off, off + BLOCK);
        off += BLOCK;

        if (isZeroBlock(header)) {
          state = { kind: "done" };
          break;
        }

        const flag = String.fromCharCode(header[156] || 0);
        const name = readString(header, 0, 100);
        const prefix = readString(header, 345, 155);
        let size = readSize(header);
        let path = prefix ? `${prefix}/${name}` : name;

        // Extension headers describe the *next* entry; they are always kept.
        const isMeta = flag === "x" || flag === "g" || flag === "L";
        if (!isMeta) {
          if (longName !== undefined) path = longName;
          if (paxPath !== undefined) path = paxPath;
          if (paxSize !== undefined) size = paxSize;
          longName = paxPath = paxSize = undefined;
        }

        const entry: TarEntry = { path, size, type: isMeta ? "other" : typeOf(flag) };
        if (!isMeta) options.onEntry?.(entry);

        const keep = isMeta || (entry.type === "file" && options.wantContent(entry));
        const padded = Math.ceil(size / BLOCK) * BLOCK;
        state = { kind: "body", entry, flag, remaining: padded, dataLeft: size, keep, chunks: [] };
        if (padded === 0) {
          // Empty body: finish immediately (falls through to completion below).
        } else {
          continue;
        }
      }

      if (state.kind === "body") {
        if (state.remaining > 0) {
          const available = pending.length - off;
          if (available === 0) break;
          const take = Math.min(state.remaining, available);
          if (state.keep && state.dataLeft > 0) {
            const dataTake = Math.min(take, state.dataLeft);
            // Copy so we don't pin the whole incoming chunk in memory.
            state.chunks.push(Buffer.from(pending.subarray(off, off + dataTake)));
            state.dataLeft -= dataTake;
          } else {
            state.dataLeft = Math.max(0, state.dataLeft - take);
          }
          off += take;
          state.remaining -= take;
          if (state.remaining > 0) break;
        }

        // Entry complete
        const { entry, flag, keep, chunks } = state;
        state = { kind: "header" };
        if (!keep) continue;
        const body = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);

        if (flag === "x") {
          const records = parsePaxRecords(body);
          if (records.path) paxPath = records.path;
          if (records.size) paxSize = parseInt(records.size, 10);
        } else if (flag === "L") {
          longName = readString(body, 0, body.length);
        } else if (flag === "g") {
          // Global header (git archive stores the commit id here). Ignored.
        } else if (options.onFile(entry, body) === false) {
          return { stopped: true };
        }
      }
    }

    pending = off < pending.length ? Buffer.from(pending.subarray(off)) : Buffer.alloc(0);
    if (state.kind === "done") break;
  }

  if (state.kind === "body") throw new Error("Truncated tar archive");
  return { stopped: false };
}
