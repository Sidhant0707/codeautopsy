// lib/__tests__/pr-impact.test.ts
import { PR_COMMENT_MARKER, computePrImpact, renderPrImpactComment, scanPatchesForSecrets } from "../github/pr-impact";
import { parsePullRequestEvent } from "../github/pr-webhook";

const graph = {
  "app/page.tsx": ["components/Header.tsx"],
  "app/api/users/route.ts": ["lib/db.ts"],
  "components/Header.tsx": ["lib/utils.ts"],
  "lib/db.ts": ["lib/utils.ts"],
  "lib/utils.ts": [],
  "lib/unused.ts": [],
};
const entries = ["app/page.tsx", "app/api/users/route.ts"];

describe("computePrImpact", () => {
  it("follows importers up to 3 levels and finds affected entry points", () => {
    const impact = computePrImpact(graph, [{ filename: "lib/utils.ts", status: "modified" }], entries);
    expect(impact.changed).toEqual([{ file: "lib/utils.ts", affected: 4, entries: 2 }]);
    expect(impact.affected).toEqual([
      { file: "components/Header.tsx", depth: 1 },
      { file: "lib/db.ts", depth: 1 },
      { file: "app/api/users/route.ts", depth: 2 },
      { file: "app/page.tsx", depth: 2 },
    ]);
    expect(impact.affectedEntries).toEqual(["app/api/users/route.ts", "app/page.tsx"]);
  });

  it("separates removed files and non-source changes", () => {
    const impact = computePrImpact(graph, [
      { filename: "lib/unused.ts", status: "modified" },
      { filename: "README.md", status: "modified" },
      { filename: "lib/old.ts", status: "removed" },
    ], entries);
    expect(impact.affected).toEqual([]);
    expect(impact.removed).toEqual(["lib/old.ts"]);
    expect(impact.otherChanges).toBe(1);
  });
});

describe("scanPatchesForSecrets", () => {
  it("flags secrets on added lines only and never returns the value", () => {
    const token = "ghp_" + "a".repeat(36);
    const found = scanPatchesForSecrets([
      { filename: "a.ts", status: "modified", patch: `@@\n+const t = "${token}";` },
      { filename: "b.ts", status: "modified", patch: `@@\n-const t = "${token}";` },
    ]);
    expect(found).toEqual([{ file: "a.ts", kind: "GitHub token" }]);
    const body = renderPrImpactComment({ impact: null, secrets: found, headSha: "a".repeat(40), graphFiles: 0, reportUrl: "https://x" });
    expect(body).not.toContain(token);
  });
});

describe("renderPrImpactComment", () => {
  it("starts with the marker (so pushes update one comment) and summarises the impact", () => {
    const impact = computePrImpact(graph, [{ filename: "lib/utils.ts", status: "modified" }], entries);
    const body = renderPrImpactComment({ impact, secrets: [], headSha: "abcdef1234567890abcdef1234567890abcdef12", graphFiles: 6, reportUrl: "https://x/analyze" });
    expect(body.startsWith(PR_COMMENT_MARKER)).toBe(true);
    expect(body).toContain("**1 changed file reach 4 other files**");
    expect(body).toContain("| `lib/utils.ts` | 4 | 2 |");
    expect(body).toContain("Commit abcdef1");
  });
});

describe("parsePullRequestEvent", () => {
  const ok = {
    action: "opened",
    installation: { id: 7 },
    repository: { name: "app", owner: { login: "acme" } },
    pull_request: { number: 12, head: { sha: "a".repeat(40) } },
  };
  it("accepts a well-formed event and rejects path tricks", () => {
    expect(parsePullRequestEvent(ok)).toEqual({ owner: "acme", repo: "app", prNumber: 12, headSha: "a".repeat(40), installationId: 7 });
    expect(parsePullRequestEvent({ ...ok, repository: { name: "..", owner: { login: "acme" } } })).toBeNull();
    expect(parsePullRequestEvent({ ...ok, pull_request: { number: 12, head: { sha: "../x" } } })).toBeNull();
  });
});
