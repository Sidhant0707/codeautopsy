// lib/__tests__/entry-points-health.test.ts
import { detectEntryPoints, isRunnableScript } from "../entry-points";
import { findImportCycles } from "../algorithms/cycles";
import { calculateHealthGrade, countHubFiles } from "../analyzer/health";
import { selectDisplaySubgraph } from "../graph/display-subgraph";

describe("detectEntryPoints", () => {
  it("finds framework, tool and test entry files but not ordinary modules", () => {
    const paths = [
      "app/page.tsx", "app/api/users/route.ts", "app/components/Header.tsx", "middleware.ts",
      "src/routes/index.tsx", "lib/utils.ts", "lib/utils.test.ts", "scripts/seed.ts",
      "tailwind.config.ts", "components/ui/index.ts", "src/components/deep/index.ts",
      "backend/app/main.py", "backend/app/models.py", "backend/tests/test_api.py",
      "packages/ui/dist/index.js", "packages/ui/src/index.ts", "packages/ui/src/button.tsx",
      "apps/mobile/app/(tabs)/home.tsx", "docs/guide.mdx",
    ];
    const entries = detectEntryPoints(paths, [
      { path: "packages/ui/package.json", content: `{ "main": "./dist/index.js" }` },
      { path: "apps/mobile/package.json", content: `{ "dependencies": { "expo-router": "6" } }` },
    ]);
    for (const expected of [
      "app/page.tsx", "app/api/users/route.ts", "middleware.ts", "src/routes/index.tsx", "lib/utils.test.ts",
      "scripts/seed.ts", "tailwind.config.ts", "backend/app/main.py", "backend/tests/test_api.py",
      "packages/ui/src/index.ts", "apps/mobile/app/(tabs)/home.tsx", "docs/guide.mdx",
    ]) {
      expect(entries).toContain(expected);
    }
    for (const notEntry of ["app/components/Header.tsx", "lib/utils.ts", "backend/app/models.py", "packages/ui/src/button.tsx", "src/components/deep/index.ts"]) {
      expect(entries).not.toContain(notEntry);
    }
  });

  it("treats runnable scripts as entry points", () => {
    expect(isRunnableScript("tools/x.py", 'if __name__ == "__main__":\n    main()')).toBe(true);
    expect(isRunnableScript("tools/x.js", "#!/usr/bin/env node\nrun()")).toBe(true);
    expect(isRunnableScript("lib/x.py", "def f(): pass")).toBe(false);
    expect(detectEntryPoints(["lib/x.py"], [], ["lib/x.py"])).toEqual(["lib/x.py"]);
  });
});

describe("findImportCycles", () => {
  it("finds loops, including self-imports, and ignores acyclic files", () => {
    const graph = { a: ["b"], b: ["c"], c: ["a"], d: ["d"], e: ["a"], f: [] };
    expect(findImportCycles(graph).sort()).toEqual([["a", "b", "c"], ["d"]]);
  });

  it("handles deep chains without overflowing the stack", () => {
    const graph: Record<string, string[]> = {};
    for (let i = 0; i < 50_000; i++) graph[`f${i}`] = [`f${i + 1}`];
    graph.f50000 = ["f0"];
    expect(findImportCycles(graph)[0]).toHaveLength(50_001);
  });
});

describe("calculateHealthGrade", () => {
  const base = { totalFiles: 100, circularDependencies: 0, hubFiles: 0, largeFilesCount: 0 };

  it("gives N/A instead of an A when no imports could be mapped", () => {
    expect(calculateHealthGrade({ ...base, graphAvailable: false }).grade).toBe("N/A");
  });

  it("penalises cycles, hubs and large files, with caps", () => {
    expect(calculateHealthGrade(base)).toMatchObject({ grade: "A", score: 100 });
    expect(calculateHealthGrade({ ...base, circularDependencies: 1 }).score).toBe(92);
    expect(calculateHealthGrade({ ...base, circularDependencies: 99 }).score).toBe(70);
    expect(calculateHealthGrade({ ...base, hubFiles: 99 }).score).toBe(85);
    expect(calculateHealthGrade({ ...base, circularDependencies: 4, hubFiles: 5, largeFilesCount: 50 }).grade).toBe("F");
  });

  it("counts hub files but not re-export barrels", () => {
    const graph: Record<string, string[]> = { hub: [], "src/index.ts": [] };
    for (let i = 0; i < 10; i++) {
      graph[`dep${i}`] = [];
      graph[`user${i}`] = ["hub", "src/index.ts"];
      graph.hub.push(`dep${i}`);
      graph["src/index.ts"].push(`dep${i}`);
    }
    expect(countHubFiles(graph)).toBe(1);
  });
});

describe("selectDisplaySubgraph", () => {
  it("keeps small graphs as they are", () => {
    const g = { a: ["b"], b: [] };
    expect(selectDisplaySubgraph(g).graph).toBe(g);
  });

  it("keeps the requested and most connected files, dropping edges to hidden ones", () => {
    const g: Record<string, string[]> = { core: [], pinned: [] };
    for (let i = 0; i < 20; i++) g[`f${i}`] = ["core"];
    const out = selectDisplaySubgraph(g, { keep: ["pinned"], max: 3 });
    expect(out.shown).toBe(3);
    expect(out.total).toBe(22);
    expect(Object.keys(out.graph)).toEqual(expect.arrayContaining(["pinned", "core"]));
    for (const targets of Object.values(out.graph)) for (const t of targets) expect(out.graph[t]).toBeDefined();
  });
});
