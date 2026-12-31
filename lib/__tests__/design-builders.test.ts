// lib/__tests__/design-builders.test.ts
import { buildHLD } from "@/lib/design/hld-builder";
import { buildLLD } from "@/lib/design/lld-builder";
import { classifyLayer, sanitizeMermaidId, sanitizeMermaidLabel } from "@/lib/design/layers";
import type { RepoData } from "@/lib/types/analyze";

function makeRepo(overrides: Partial<RepoData> = {}): RepoData {
  return {
    owner: "acme",
    repo: "demo-app",
    description: "Demo full-stack app",
    stars: 42,
    language: "TypeScript",
    totalFiles: 12,
    entryPoints: ["app/page.tsx"],
    mermaidDiagram: "graph TD\n  A --> B",
    analysis: {
      architecture_pattern: "Layered Next.js App",
      what_it_does: "Runs a demo app",
      execution_flow: [],
      tech_stack: [
        { name: "Next.js", purpose: "Web framework" },
        { name: "Supabase", purpose: "Postgres database and auth" },
        { name: "Upstash Redis", purpose: "Rate limiting" },
      ],
      key_modules: [
        { file: "lib/services/authService.ts", role: "Auth", why_it_exists: "Handles sessions" },
      ],
      onboarding_guide: [],
      blast_radius: [],
    },
    dependencyGraph: {
      "app/page.tsx": ["components/Dashboard.tsx", "app/api/users/route.ts"],
      "components/Dashboard.tsx": ["lib/utils/format.ts"],
      "app/api/users/route.ts": ["lib/services/authService.ts", "lib/db/users.ts"],
      "lib/services/authService.ts": ["lib/db/users.ts", "lib/utils/format.ts"],
      "lib/db/users.ts": [],
      "lib/utils/format.ts": [],
      "lib/__tests__/authService.test.ts": ["lib/services/authService.ts"],
    },
    symbolIndex: {
      "app/page.tsx": "HomePage, metadata",
      "app/api/users/route.ts": "GET, POST",
      "lib/services/authService.ts": "AuthService, verifySession, DEFAULT_TTL",
      "lib/db/users.ts": "findUserById, createUser",
      "lib/utils/format.ts": "formatDate",
    },
    fileMetrics: [
      { path: "app/page.tsx", size: 100 },
      { path: "lib/services/authService.ts", size: 220 },
    ],
    pageRankScores: {
      "lib/db/users.ts": 0.4,
      "lib/services/authService.ts": 0.35,
      "app/api/users/route.ts": 0.15,
      "app/page.tsx": 0.1,
    },
    ...overrides,
  };
}

describe("layer helpers", () => {
  it("classifies API, data, entry, service, and lib files accurately", () => {
    expect(classifyLayer("app/api/users/route.ts")).toBe("api");
    expect(classifyLayer("lib/db/users.ts")).toBe("data");
    expect(classifyLayer("components/Dashboard.tsx")).toBe("entry");
    expect(classifyLayer("lib/services/authService.ts")).toBe("service");
    expect(classifyLayer("lib/utils/format.ts")).toBe("lib");
  });

  it("sanitizes Mermaid identifiers and labels", () => {
    expect(sanitizeMermaidId("123-foo/bar.ts")).toBe("n_123_foo_bar_ts");
    expect(sanitizeMermaidId("end")).toBe("m_end");
    expect(sanitizeMermaidLabel('a "b" [c] {d}\ne')).toBe("a b c d e");
  });
});

describe("buildHLD", () => {
  it("builds a layered Mermaid flowchart LR excluding tests and attaching external services", () => {
    const hld = buildHLD(makeRepo());

    expect(hld.isEmpty).toBe(false);
    expect(hld.mermaid).toContain("flowchart LR");
    expect(hld.mermaid).toContain("subgraph sg_entry");
    expect(hld.mermaid).toContain("subgraph sg_api");
    expect(hld.mermaid).toContain("subgraph sg_service");
    expect(hld.mermaid).toContain("subgraph sg_data");
    expect(hld.mermaid).not.toContain("authService.test.ts");
    expect(hld.externalServices).toEqual(["Supabase", "Upstash Redis"]);
    expect(hld.mermaid).toContain("subgraph sg_external");
  });

  it("handles empty repos gracefully", () => {
    const hld = buildHLD(makeRepo({ dependencyGraph: {}, fileMetrics: [] }));
    expect(hld.isEmpty).toBe(true);
    expect(hld.mermaid).toContain("flowchart LR");
  });
});

describe("buildLLD", () => {
  it("builds a Mermaid classDiagram with symbols, stereotypes, and import edges", () => {
    const lld = buildLLD(makeRepo());

    expect(lld.isEmpty).toBe(false);
    expect(lld.mermaid).toContain("classDiagram");
    expect(lld.mermaid).toContain("class authService {");
    expect(lld.mermaid).toContain("<<service>>");
    expect(lld.mermaid).toContain("+AuthService");
    expect(lld.mermaid).toContain("+verifySession()");
    expect(lld.mermaid).toContain("+DEFAULT_TTL");
    expect(lld.mermaid).toContain("authService --> users : imports");
    expect(lld.edgeCount).toBeGreaterThan(0);
    expect(lld.symbolCount).toBeGreaterThan(0);
  });

  it("falls back to import/dependent counts when symbolIndex is missing", () => {
    const lld = buildLLD(makeRepo({ symbolIndex: {} }));
    expect(lld.isEmpty).toBe(false);
    expect(lld.mermaid).toContain("+int imports =");
    expect(lld.mermaid).toContain("+int dependents =");
  });

  it("handles empty repos gracefully", () => {
    const lld = buildLLD(makeRepo({ dependencyGraph: {}, symbolIndex: {} }));
    expect(lld.isEmpty).toBe(true);
    expect(lld.mermaid).toContain("classDiagram");
  });
});
