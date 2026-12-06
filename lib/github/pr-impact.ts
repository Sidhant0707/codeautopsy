// lib/github/pr-impact.ts
//
// Deterministic pull-request blast radius from the import graph: which files
// import the changed files (directly or through other files), and which pages,
// API routes and scripts are affected. No AI involved.

export const PR_COMMENT_MARKER = "<!-- codeautopsy:pr-impact -->";
const MAX_DEPTH = 3;

export interface ChangedFile {
  filename: string;
  status: string; // added | modified | removed | renamed | ...
  patch?: string;
}

export interface PrImpact {
  /** Changed files that are part of the import graph. */
  changed: Array<{ file: string; affected: number; entries: number }>;
  /** Files reached through imports, nearest first. */
  affected: Array<{ file: string; depth: number }>;
  /** Pages, routes, scripts and other entry points among the changed + affected files. */
  affectedEntries: string[];
  removed: string[];
  otherChanges: number; // docs, configs, assets…
}

export function computePrImpact(
  graph: Record<string, string[]>,
  changedFiles: ChangedFile[],
  entryPoints: string[],
): PrImpact {
  const importers = new Map<string, string[]>();
  for (const [src, targets] of Object.entries(graph)) {
    for (const t of targets) importers.set(t, [...(importers.get(t) ?? []), src]);
  }
  const entrySet = new Set(entryPoints);
  const changedSet = new Set(changedFiles.filter((f) => f.status !== "removed").map((f) => f.filename));

  const depthOf = new Map<string, number>();
  const changed: PrImpact["changed"] = [];

  for (const file of changedSet) {
    if (!(file in graph)) continue;
    const seen = new Set<string>([file]);
    let frontier = [file];
    for (let depth = 1; depth <= MAX_DEPTH && frontier.length; depth++) {
      const next: string[] = [];
      for (const f of frontier) {
        for (const imp of importers.get(f) ?? []) {
          if (seen.has(imp)) continue;
          seen.add(imp);
          next.push(imp);
          if (!changedSet.has(imp)) depthOf.set(imp, Math.min(depthOf.get(imp) ?? depth, depth));
        }
      }
      frontier = next;
    }
    seen.delete(file);
    changed.push({
      file,
      affected: [...seen].filter((f) => !changedSet.has(f)).length,
      entries: [...seen, file].filter((f) => entrySet.has(f)).length,
    });
  }

  changed.sort((a, b) => b.affected - a.affected);
  const affected = [...depthOf.entries()]
    .map(([file, depth]) => ({ file, depth }))
    .sort((a, b) => a.depth - b.depth || a.file.localeCompare(b.file));
  const affectedEntries = [...new Set([...changed.map((c) => c.file), ...affected.map((a) => a.file)])]
    .filter((f) => entrySet.has(f))
    .sort();

  return {
    changed,
    affected,
    affectedEntries,
    removed: changedFiles.filter((f) => f.status === "removed").map((f) => f.filename),
    otherChanges: changedFiles.filter((f) => f.status !== "removed" && !(f.filename in graph)).length,
  };
}

// ─── Secret scan (added lines only; the value itself is never echoed) ─────────

const SECRET_PATTERNS: Array<[string, RegExp]> = [
  ["GitHub token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b/],
  ["GitHub fine-grained token", /\bgithub_pat_[A-Za-z0-9_]{60,}\b/],
  ["Groq API key", /\bgsk_[A-Za-z0-9]{32,}\b/],
  ["OpenAI-style API key", /\bsk-[A-Za-z0-9_-]{32,}\b/],
  ["AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["Slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Private key", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/],
];

export function scanPatchesForSecrets(files: ChangedFile[]): Array<{ file: string; kind: string }> {
  const found: Array<{ file: string; kind: string }> = [];
  for (const f of files) {
    const added = (f.patch ?? "")
      .split("\n")
      .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
      .join("\n");
    for (const [kind, re] of SECRET_PATTERNS) {
      if (re.test(added)) found.push({ file: f.filename, kind });
    }
  }
  return found;
}

// ─── Comment ──────────────────────────────────────────────────────────────────

const code = (p: string) => `\`${p.replace(/`/g, "")}\``;

export function renderPrImpactComment(params: {
  impact: PrImpact | null;
  secrets: Array<{ file: string; kind: string }>;
  headSha: string;
  graphFiles: number;
  reportUrl: string;
  note?: string;
}): string {
  const { impact, secrets, headSha, graphFiles, reportUrl, note } = params;
  const out: string[] = [PR_COMMENT_MARKER, "### 🩺 CodeAutopsy blast radius", ""];

  if (secrets.length) {
    out.push(
      `> [!WARNING]\n> Possible secrets added in this diff: ${secrets
        .map((s) => `${s.kind} in ${code(s.file)}`)
        .join(", ")}. If they're real, revoke them now; removing them from the branch isn't enough.`,
      "",
    );
  }

  if (!impact) {
    out.push(note ?? "The import graph couldn't be built for this pull request.");
  } else if (impact.changed.length === 0) {
    out.push(
      impact.removed.length
        ? `This PR removes ${impact.removed.length} file(s) and changes no source files that other files import.`
        : "No changed file is imported by other source files, so nothing else is affected through imports.",
    );
  } else {
    const total = impact.affected.length;
    out.push(
      `**${impact.changed.length} changed file${impact.changed.length === 1 ? "" : "s"} reach ${total} other file${
        total === 1 ? "" : "s"
      }** through imports (up to ${MAX_DEPTH} levels)` +
        (impact.affectedEntries.length
          ? `, including **${impact.affectedEntries.length} page${impact.affectedEntries.length === 1 ? "" : "s"}, route${
              impact.affectedEntries.length === 1 ? "" : "s"
            } or entry point${impact.affectedEntries.length === 1 ? "" : "s"}**.`
          : "."),
      "",
      "| Changed file | Files affected | Entry points affected |",
      "|---|---:|---:|",
      ...impact.changed.slice(0, 15).map((c) => `| ${code(c.file)} | ${c.affected} | ${c.entries} |`),
    );
    if (impact.changed.length > 15) out.push(`| …and ${impact.changed.length - 15} more | | |`);

    if (impact.affectedEntries.length) {
      out.push(
        "",
        `<details><summary>Affected pages, routes and entry points (${impact.affectedEntries.length})</summary>`,
        "",
        ...impact.affectedEntries.slice(0, 40).map((f) => `- ${code(f)}`),
        impact.affectedEntries.length > 40 ? `- …and ${impact.affectedEntries.length - 40} more` : "",
        "",
        "</details>",
      );
    }
    if (total) {
      const label = (d: number) => (d === 1 ? "imports a changed file" : `${d} levels away`);
      out.push(
        "",
        `<details><summary>Affected files (${total})</summary>`,
        "",
        ...impact.affected.slice(0, 40).map((a) => `- ${code(a.file)} — ${label(a.depth)}`),
        total > 40 ? `- …and ${total - 40} more` : "",
        "",
        "</details>",
      );
    }
    if (impact.removed.length) out.push("", `Removed: ${impact.removed.slice(0, 10).map(code).join(", ")}`);
  }

  out.push(
    "",
    `<sub>Commit ${headSha.slice(0, 7)} · import graph of ${graphFiles} files · updated on every push · [Open full report](${reportUrl})</sub>`,
  );
  return out.filter((l, i, arr) => !(l === "" && arr[i - 1] === "")).join("\n");
}
