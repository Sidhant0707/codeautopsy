// lib/chat/context.ts
//
// Server side of repo chat: fetches the files the browser picked (at the exact
// analysed commit) and turns them into a prompt that fits the plan's budget.

import { buildExcerpt } from "@/lib/chat/retrieval";

export interface ChatRepoInfo {
  owner: string;
  repo: string;
  /** Commit SHA (or branch name for analyses made before SHAs were stored). */
  ref: string;
  description?: string;
  language?: string;
  architecture?: string;
  summary?: string;
  entryPoints?: string[];
  /** Files to read, most relevant first (chosen in the browser). */
  files: string[];
}

export interface ChatFile {
  path: string;
  content: string;
}

const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const REF_RE = /^[A-Za-z0-9_./-]{1,100}$/;
const MAX_FIELD = 600;

function cleanPath(p: unknown): string | null {
  if (typeof p !== "string" || p.length === 0 || p.length > 300) return null;
  if (p.startsWith("/") || p.includes("\\") || p.split("/").some((s) => s === ".." || s === "." || s === "")) return null;
  return p;
}

const text = (v: unknown, max = MAX_FIELD) => (typeof v === "string" ? v.slice(0, max) : undefined);

/** Validates the `repo` object sent by the browser. Returns null if unusable. */
export function parseChatRepo(raw: unknown, maxFiles: number): ChatRepoInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.owner !== "string" || !NAME_RE.test(r.owner)) return null;
  if (typeof r.repo !== "string" || !NAME_RE.test(r.repo)) return null;
  if (typeof r.ref !== "string" || !REF_RE.test(r.ref) || r.ref.includes("..")) return null;
  const files = Array.isArray(r.files)
    ? [...new Set(r.files.map(cleanPath).filter((p): p is string => p !== null))].slice(0, maxFiles)
    : [];
  return {
    owner: r.owner,
    repo: r.repo,
    ref: r.ref,
    description: text(r.description),
    language: text(r.language, 40),
    architecture: text(r.architecture, 200),
    summary: text(r.summary),
    entryPoints: Array.isArray(r.entryPoints)
      ? r.entryPoints.map(cleanPath).filter((p): p is string => p !== null).slice(0, 5)
      : undefined,
    files,
  };
}

/** Validates files sent inline (local uploads, which GitHub can't serve). */
export function parseInlineFiles(raw: unknown, maxFiles: number, maxChars: number): ChatFile[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatFile[] = [];
  for (const f of raw.slice(0, maxFiles)) {
    const path = cleanPath((f as ChatFile)?.path);
    const content = (f as ChatFile)?.content;
    if (path && typeof content === "string") out.push({ path, content: content.slice(0, maxChars) });
  }
  return out;
}

/** Fetches files at `ref`. Files that fail (private, deleted, too big) are skipped. */
export async function fetchChatFiles(info: ChatRepoInfo, token?: string, timeoutMs = 6_000): Promise<ChatFile[]> {
  const results = await Promise.all(
    info.files.map(async (path): Promise<ChatFile | null> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const url =
          `https://api.github.com/repos/${info.owner}/${info.repo}/contents/` +
          `${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(info.ref)}`;
        const headers: Record<string, string> = {
          Accept: "application/vnd.github.raw+json",
          "X-GitHub-Api-Version": "2022-11-28",
        };
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch(url, { headers, signal: controller.signal, cache: "no-store" });
        if (!res.ok) return null;
        return { path, content: await res.text() };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return results.filter((f): f is ChatFile => f !== null);
}

/**
 * Builds the system prompt: a short repo summary plus excerpts of the chosen
 * files, all within `budgetChars`. Earlier (more relevant) files get more room.
 */
export function buildChatPrompt(
  info: Pick<ChatRepoInfo, "owner" | "repo" | "description" | "language" | "architecture" | "summary" | "entryPoints">,
  files: ChatFile[],
  question: string,
  budgetChars: number,
): { prompt: string; sources: string[] } {
  const header = [
    `Repository: ${info.owner}/${info.repo}`,
    info.language && `Language: ${info.language}`,
    info.description && `Description: ${info.description}`,
    info.architecture && `Architecture: ${info.architecture}`,
    info.summary && `Summary: ${info.summary}`,
    info.entryPoints?.length && `Entry points: ${info.entryPoints.slice(0, 3).join(", ")}`,
  ]
    .filter(Boolean)
    .join("\n");

  let remaining = Math.max(0, budgetChars - header.length);
  const sections: string[] = [];
  const sources: string[] = [];

  // The most relevant file gets the most room; unused room rolls over.
  const RANK_WEIGHTS = [0.4, 0.22, 0.15, 0.12, 0.11, 0.1, 0.1, 0.1];
  files.forEach((file, i) => {
    const weightsLeft = RANK_WEIGHTS.slice(i, files.length).reduce((a, b) => a + b, 0) || 1;
    const share = Math.floor((remaining * (RANK_WEIGHTS[i] ?? 0.1)) / weightsLeft);
    const room = Math.min(remaining, Math.max(400, share));
    if (room < 300) return;
    const excerpt = buildExcerpt(file.content, question, room - file.path.length - 20);
    const section = `--- ${file.path} ---\n${excerpt}`;
    sections.push(section);
    sources.push(file.path);
    remaining -= section.length;
  });

  const prompt = `You are a senior engineer answering questions about one codebase.

Use the code excerpts below. Excerpts are numbered by line ("  42| code"); "…" marks skipped lines.
- Cite the files you rely on as path:line (for example lib/auth.ts:42).
- If the answer isn't in the excerpts, say so plainly and name the files most likely to contain it. Do not invent code.
- Be concise and specific to this repository.

${header}

CODE EXCERPTS:
${sections.length ? sections.join("\n\n") : "(No file contents were available for this question.)"}`;

  return { prompt, sources };
}
