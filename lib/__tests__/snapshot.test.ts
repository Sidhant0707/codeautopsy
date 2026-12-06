// lib/__tests__/snapshot.test.ts
import { gzipSync } from "node:zlib";
import { parsePaxRecords } from "../github/tar";
import { readSnapshotFromGzip, stripArchiveRoot, SnapshotError } from "../github/snapshot";

// ── Minimal tar writer (same layout `git archive` produces) ─────────────────

function header(name: string, size: number, type: string): Buffer {
  const h = Buffer.alloc(512, 0);
  h.write(name.slice(0, 100), 0, "utf8");
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148); // checksum placeholder (spaces)
  h.write(type, 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (const byte of h) sum += byte;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}

function pad(data: Buffer): Buffer {
  const rest = data.length % 512;
  return rest ? Buffer.concat([data, Buffer.alloc(512 - rest, 0)]) : data;
}

function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let len = body.length + 1;
  while (String(len).length + body.length !== len) len = String(len).length + body.length;
  return `${len}${body}`;
}

function buildTar(entries: Array<{ path: string; content?: string; type?: string; pax?: boolean }>): Buffer {
  const parts: Buffer[] = [];
  const global = Buffer.from(paxRecord("comment", "0123456789abcdef0123456789abcdef01234567"));
  parts.push(header("pax_global_header", global.length, "g"), pad(global));
  for (const e of entries) {
    const data = Buffer.from(e.content ?? "");
    if (e.pax) {
      const record = Buffer.from(paxRecord("path", e.path));
      parts.push(header("PaxHeader/x", record.length, "x"), pad(record));
    }
    parts.push(header(e.pax ? "placeholder-name" : e.path, data.length, e.type ?? "0"));
    if (data.length) parts.push(pad(data));
  }
  parts.push(Buffer.alloc(1024, 0));
  return Buffer.concat(parts);
}

async function* chunks(buf: Buffer, size: number): AsyncGenerator<Buffer> {
  for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size);
}

const LIMITS = { maxDownloadBytes: 10_000_000, maxFiles: 100, maxContentBytes: 1_000_000 };

describe("readSnapshotFromGzip", () => {
  const longPath = `o-r-abc1234/${"deep/".repeat(30)}file.ts`;
  const tar = buildTar([
    { path: "o-r-abc1234/", type: "5" },
    { path: "o-r-abc1234/src/index.ts", content: 'import { a } from "./a";\n' },
    { path: "o-r-abc1234/src/a.ts", content: "export const a = 1;\n" },
    { path: "o-r-abc1234/logo.png", content: "\x89PNG binary" },
    { path: longPath, content: "export {};\n", pax: true },
    { path: "o-r-abc1234/empty.ts", content: "" },
  ]);
  const gz = gzipSync(tar);
  const wantTs = (p: string) => p.endsWith(".ts");

  it.each([1, 7, 512, 100_000])("reads every file correctly with %i-byte chunks", async (size) => {
    const snap = await readSnapshotFromGzip(chunks(gz, size), wantTs, LIMITS);
    expect(snap.entries.map((e) => e.path)).toEqual([
      "src/index.ts",
      "src/a.ts",
      "logo.png",
      `${"deep/".repeat(30)}file.ts`,
      "empty.ts",
    ]);
    expect(snap.files.find((f) => f.path === "src/index.ts")?.content).toBe('import { a } from "./a";\n');
    expect(snap.files.find((f) => f.path.endsWith("deep/file.ts"))?.content).toBe("export {};\n");
    expect(snap.files.some((f) => f.path === "logo.png")).toBe(false);
    expect(snap.truncated).toBe(false);
  });

  it("stops keeping contents at maxFiles but still lists every path", async () => {
    const snap = await readSnapshotFromGzip(chunks(gz, 64), wantTs, { ...LIMITS, maxFiles: 1 });
    expect(snap.files).toHaveLength(1);
    expect(snap.entries).toHaveLength(5);
    expect(snap.truncated).toBe(true);
  });

  it("rejects archives over maxDownloadBytes", async () => {
    await expect(
      readSnapshotFromGzip(chunks(gz, 64), wantTs, { ...LIMITS, maxDownloadBytes: 100 }),
    ).rejects.toBeInstanceOf(SnapshotError);
  });

  it("rejects data that isn't gzip", async () => {
    await expect(readSnapshotFromGzip(chunks(tar, 512), wantTs, LIMITS)).rejects.toBeInstanceOf(SnapshotError);
  });
});

describe("tar helpers", () => {
  it("parses pax records", () => {
    const data = Buffer.from(paxRecord("path", "a/b.ts") + paxRecord("size", "42"));
    expect(parsePaxRecords(data)).toEqual({ path: "a/b.ts", size: "42" });
  });

  it("strips GitHub's top folder", () => {
    expect(stripArchiveRoot("owner-repo-abc1234/src/x.ts")).toBe("src/x.ts");
    expect(stripArchiveRoot("owner-repo-abc1234/")).toBe("");
  });
});
