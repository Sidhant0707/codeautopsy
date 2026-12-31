// lib/__tests__/design-builders.test.ts
import { buildHLD } from "@/lib/design/hld-builder";
import { buildLLD } from "@/lib/design/lld-builder";
import {
  buildRuntimeContext,
  classifyLayer,
  classifyStereotype,
  detectRuntime,
  isTrivialModuleFile,
  pluralize,
  sanitizeMermaidId,
  sanitizeMermaidLabel,
} from "@/lib/design/layers";
import { validateHLD, validateLLD } from "@/lib/design/validate";
import type { RepoData } from "@/lib/types/analyze";

/**
 * Lightweight deterministic Mermaid syntax validator that runs in pure Node/Jest
 * without requiring a browser DOM. Checks headers, balanced blocks/delimiters,
 * quote parity, and valid identifier/edge syntax.
 */
function assertValidMermaidFlowchart(diagram: string): void {
  const lines = diagram.split("\n").map((l) => l.trim()).filter(Boolean);
  expect(lines[0]).toMatch(/^flowchart (LR|TD|TB|RL)$/);

  let subgraphDepth = 0;
  for (const line of lines.slice(1)) {
    // Every double-quote pair must be balanced
    const quoteCount = (line.match(/"/g) ?? []).length;
    expect(quoteCount % 2).toBe(0);

    if (/^subgraph\s+[A-Za-z0-9_]+\[".+"\]$/.test(line)) {
      subgraphDepth++;
    } else if (line === "end") {
      subgraphDepth--;
      expect(subgraphDepth).toBeGreaterThanOrEqual(0);
    } else if (/^direction\s+(LR|TD|TB|RL)$/.test(line)) {
      expect(subgraphDepth).toBeGreaterThan(0);
    } else if (/^[A-Za-z0-9_]+\[".+"\]$/.test(line)) {
      // Valid node declaration
    } else if (/^[A-Za-z0-9_]+\s+(-->|-\.->)\|"[^"]+"\|\s+[A-Za-z0-9_]+$/.test(line)) {
      // Valid labeled edge
    } else if (/^classDef\s+[A-Za-z0-9_]+\s+.+$/.test(line)) {
      // Valid classDef
    } else if (/^class\s+[A-Za-z0-9_]+\s+[A-Za-z0-9_]+$/.test(line)) {
      // Valid class assignment
    } else {
      throw new Error(`Unexpected Mermaid flowchart syntax line: ${line}`);
    }
  }
  expect(subgraphDepth).toBe(0);
}

function assertValidMermaidClassDiagram(diagram: string): void {
  const lines = diagram.split("\n").map((l) => l.trim()).filter(Boolean);
  expect(lines[0]).toBe("classDiagram");

  let braceDepth = 0;
  for (const line of lines.slice(1)) {
    if (/^namespace\s+[A-Za-z0-9_]+\s+\{$/.test(line)) {
      braceDepth++;
    } else if (/^class\s+[A-Za-z0-9_]+\s+\{$/.test(line)) {
      braceDepth++;
    } else if (/^class\s+[A-Za-z0-9_]+$/.test(line)) {
      // Standalone empty class declaration
    } else if (line === "}") {
      braceDepth--;
      expect(braceDepth).toBeGreaterThanOrEqual(0);
    } else if (/^<<[a-zA-Z0-9_-]+>>$/.test(line)) {
      expect(braceDepth).toBeGreaterThan(0);
    } else if (/^[+-][A-Za-z0-9_]+(\(\))?$/.test(line)) {
      expect(braceDepth).toBeGreaterThan(0);
    } else if (/^[A-Za-z0-9_]+\s+\.\.>\s+[A-Za-z0-9_]+$/.test(line)) {
      expect(braceDepth).toBe(0);
    } else {
      throw new Error(`Unexpected Mermaid classDiagram syntax line: ${line}`);
    }
  }
  expect(braceDepth).toBe(0);
}

function makeBaseRepo(overrides: Partial<RepoData> = {}): RepoData {
  return {
    owner: "acme",
    repo: "demo-app",
    description: "Demo app",
    stars: 42,
    language: "TypeScript",
    totalFiles: 12,
    entryPoints: [],
    mermaidDiagram: "graph TD\n  A --> B",
    analysis: {
      architecture_pattern: "Layered App",
      what_it_does: "Runs a demo app",
      execution_flow: [],
      tech_stack: [],
      key_modules: [],
      onboarding_guide: [],
      blast_radius: [],
    },
    dependencyGraph: {},
    symbolIndex: {},
    fileMetrics: [],
    pageRankScores: {},
    ...overrides,
  };
}

function makeFullstackFastApiReactRepo(): RepoData {
  return makeBaseRepo({
    owner: "harsh-space",
    repo: "skillo",
    language: "Python",
    entryPoints: ["backend/app/main.py", "frontend/app/page.tsx"],
    analysis: {
      architecture_pattern: "FastAPI + Next.js",
      what_it_does: "Skill roadmap generator",
      execution_flow: [],
      tech_stack: [
        { name: "FastAPI", purpose: "Python API" },
        { name: "Next.js", purpose: "React frontend" },
        { name: "Groq LLM", purpose: "Explanation generation" },
      ],
      key_modules: [
        {
          file: "backend/app/services/goal_parser.py",
          role: "Goal parser",
          why_it_exists: "Parses user goals",
        },
      ],
      onboarding_guide: [],
      blast_radius: [],
    },
    dependencyGraph: {
      "frontend/app/page.tsx": [
        "frontend/components/RoadmapTimeline.tsx",
        "frontend/lib/api.ts",
      ],
      "frontend/components/RoadmapTimeline.tsx": ["frontend/lib/localStorage.ts"],
      "frontend/lib/api.ts": ["frontend/lib/env.ts"],
      "frontend/lib/localStorage.ts": [],
      "frontend/lib/env.ts": [],
      "backend/app/__init__.py": [],
      "backend/app/version.py": [],
      "backend/app/main.py": ["backend/app/api/explain.py"],
      "backend/app/api/explain.py": [
        "backend/app/services/xai.py",
        "backend/app/schemas.py",
      ],
      "backend/app/api/feedback.py": ["backend/app/services/feedback.py"],
      "backend/app/services/feedback.py": ["backend/app/schemas.py"],
      "backend/app/services/goal_parser.py": [
        "backend/app/services/embedding_service.py",
        "backend/app/services/db.py",
      ],
      "backend/app/services/xai.py": [
        "backend/app/services/db.py",
        "backend/app/version.py",
      ],
      "backend/app/services/embedding_service.py": [],
      "backend/app/services/db.py": ["backend/app/schemas.py"],
      "backend/app/schemas.py": ["backend/app/version.py"],
      "backend/app/run_v2_experiments.py": ["backend/app/services/goal_parser.py"],
      "backend/tests/test_api.py": ["backend/app/main.py"],
      "backend/data/seed_skills.json": [],
    },
    symbolIndex: {
      "frontend/app/page.tsx": "HomePage",
      "frontend/components/RoadmapTimeline.tsx": "RoadmapTimeline",
      "frontend/lib/api.ts": "ApiError, fetchRoadmap, parseGoal",
      "frontend/lib/localStorage.ts":
        "listSavedRoadmaps, getActiveRoadmapId, STORAGE_KEY",
      "frontend/lib/env.ts": "getApiBaseUrl, AppConfig",
      "backend/app/main.py": "app, create_app",
      "backend/app/api/explain.py": "explain_endpoint",
      "backend/app/services/goal_parser.py":
        "_validate_llm, _get_context, parse_goal, LLMGoalOutput",
      "backend/app/services/xai.py":
        "_template_fallback, generate_explanation, LLMExplanationOutput",
      "backend/app/services/embedding_service.py":
        "_l2_normalize, encode_texts, encode_text",
      "backend/app/services/db.py": "TaxonomyStore",
      "backend/app/schemas.py":
        "GoalParseRequest, GoalParseResponse, RoadmapStep",
      "backend/app/version.py": "VERSION",
    },
  });
}

function makeNextJsRepo(prefix = ""): RepoData {
  const p = (path: string) => (prefix ? `${prefix}/${path}` : path);
  return makeBaseRepo({
    owner: "acme",
    repo: prefix ? "next-src-app" : "next-app",
    entryPoints: [p("app/page.tsx")],
    analysis: {
      architecture_pattern: "Next.js App Router",
      what_it_does: "SaaS web app",
      execution_flow: [],
      tech_stack: [
        { name: "Supabase", purpose: "Postgres DB" },
        { name: "Upstash Redis", purpose: "Rate limiting" },
      ],
      key_modules: [],
      onboarding_guide: [],
      blast_radius: [],
    },
    dependencyGraph: {
      [p("app/page.tsx")]: [p("components/Dashboard.tsx"), p("app/api/users/route.ts")],
      [p("components/Dashboard.tsx")]: [p("lib/utils/format.ts")],
      [p("app/api/users/route.ts")]: [p("lib/services/authService.ts"), p("lib/db/users.ts")],
      [p("lib/services/authService.ts")]: [p("lib/db/users.ts"), p("lib/utils/format.ts")],
      [p("lib/db/users.ts")]: [],
      [p("lib/utils/format.ts")]: [],
      [p("lib/__tests__/authService.test.ts")]: [p("lib/services/authService.ts")],
    },
    symbolIndex: {
      [p("app/page.tsx")]: "HomePage",
      [p("app/api/users/route.ts")]: "GET, POST",
      [p("lib/services/authService.ts")]: "AuthService, verifySession, DEFAULT_TTL",
      [p("lib/db/users.ts")]: "findUserById, createUser",
      [p("lib/utils/format.ts")]: "formatDate",
    },
  });
}

describe("runtime & layer classification", () => {
  it("classifies Next.js API routes as backend_node for both app/ and src/app/ layouts", () => {
    for (const prefix of ["", "src"]) {
      const p = (s: string) => (prefix ? `${prefix}/${s}` : s);
      const files = [
        p("app/page.tsx"),
        p("components/Dashboard.tsx"),
        p("app/api/users/route.ts"),
        p("lib/db/users.ts"),
      ];
      const ctx = buildRuntimeContext(files);

      expect(detectRuntime(p("app/page.tsx"), ctx)).toBe("frontend");
      expect(detectRuntime(p("components/Dashboard.tsx"), ctx)).toBe("frontend");
      expect(detectRuntime(p("app/api/users/route.ts"), ctx)).toBe("backend_node");
      expect(detectRuntime(p("lib/db/users.ts"), ctx)).toBe("backend_node");
    }
  });

  it("separates frontend and backend runtimes in FastAPI + React repos", () => {
    const files = [
      "frontend/app/page.tsx",
      "frontend/lib/api.ts",
      "frontend/lib/localStorage.ts",
      "backend/app/main.py",
      "backend/app/api/explain.py",
      "backend/app/services/db.py",
    ];
    const ctx = buildRuntimeContext(files);

    expect(detectRuntime("frontend/lib/api.ts", ctx)).toBe("frontend");
    expect(detectRuntime("frontend/lib/localStorage.ts", ctx)).toBe("frontend");
    expect(detectRuntime("backend/app/main.py", ctx)).toBe("backend_python");
    expect(detectRuntime("backend/app/api/explain.py", ctx)).toBe("backend_python");

    expect(classifyLayer("frontend/lib/api.ts", new Set(), "frontend")).toBe("client");
    expect(classifyLayer("frontend/lib/localStorage.ts", new Set(), "frontend")).toBe("client");
    expect(classifyLayer("backend/app/api/explain.py", new Set(), "backend_python")).toBe("api");
    expect(classifyStereotype("frontend/lib/api.ts", "frontend", "client", [])).toBe("client");
    expect(classifyStereotype("frontend/lib/localStorage.ts", "frontend", "client", [])).toBe("client-store");
    expect(classifyStereotype("backend/app/services/db.py", "backend_python", "service", ["TaxonomyStore"])).toBe("repository");
    expect(classifyStereotype("backend/app/schemas.py", "backend_python", "data", [])).toBe("schema");
  });

  it("only treats __init__.py and __main__.py as trivial when empty/without logic", () => {
    // Without context: never unconditionally excluded
    expect(isTrivialModuleFile("pkg/__init__.py")).toBe(false);
    expect(isTrivialModuleFile("pkg/__main__.py")).toBe(false);

    // Empty marker: trivial
    expect(
      isTrivialModuleFile("pkg/__init__.py", {
        symbolCount: 0,
        outDegree: 0,
        contentLength: 0,
      }),
    ).toBe(true);

    // Non-empty with symbols/imports/content: preserved!
    expect(
      isTrivialModuleFile("pkg/__init__.py", {
        symbolCount: 2,
        outDegree: 1,
      }),
    ).toBe(false);
    expect(
      isTrivialModuleFile("pkg/__main__.py", {
        symbolCount: 0,
        outDegree: 0,
        contentLength: 240,
      }),
    ).toBe(false);

    // Version stub remains trivial
    expect(isTrivialModuleFile("backend/app/version.py")).toBe(true);
    expect(isTrivialModuleFile("backend/app/main.py")).toBe(false);
  });

  it("pluralizes accurately and sanitizes Mermaid tokens", () => {
    expect(pluralize(1, "file")).toBe("1 file");
    expect(pluralize(3, "file")).toBe("3 files");
    expect(sanitizeMermaidId("123-foo/bar.ts")).toBe("n_123_foo_bar_ts");
    expect(sanitizeMermaidId("namespace")).toBe("m_namespace");
    expect(sanitizeMermaidLabel('a "b" [c] {d}\ne')).toBe("a b c d e");
  });
});

describe("buildHLD accuracy & Mermaid syntax", () => {
  it("never fabricates HTTP boundary edges or arbitrary external service edges", () => {
    const hld = buildHLD(makeFullstackFastApiReactRepo());
    expect(validateHLD(hld).valid).toBe(true);
    assertValidMermaidFlowchart(hld.mermaid);

    expect(hld.runtimes.map((r) => r.id)).toEqual(["frontend", "backend_python"]);
    expect(hld.foldedTrivialCount).toBe(2); // empty __init__.py + version.py
    expect(hld.excludedNonCodeCount).toBe(3); // run_v2_experiments.py + test_api.py + seed_skills.json
    expect(hld.mermaid).toContain("subgraph rt_frontend");
    expect(hld.mermaid).toContain("subgraph rt_backend_python");

    // No fabricated HTTP/API boundary edges or unverified external service links
    expect(hld.mermaid).not.toContain("HTTP / API boundary");
    expect(hld.mermaid).not.toContain("sg_external");
    expect(hld.mermaid).not.toContain("-.-> ext_");
    expect(hld.externalServices).toEqual(["Groq LLM"]);

    // Non-runtime / trivial files excluded
    expect(hld.mermaid).not.toContain("__init__.py");
    expect(hld.mermaid).not.toContain("version.py");
    expect(hld.mermaid).not.toContain("run_v2_experiments.py");
    expect(hld.mermaid).not.toContain("1 files");

    // services/feedback.py -> service, api/feedback.py -> api
    const pyService = hld.layers.find((l) => l.key === "backend_python_service");
    const pyApi = hld.layers.find((l) => l.key === "backend_python_api");
    expect(pyService).toBeDefined();
    expect(pyApi).toBeDefined();
    expect(pyApi!.topFileLabels.filter((x) => x === "feedback.py").length).toBeLessThanOrEqual(1);
  });

  it("handles both Next.js app/ and src/app/ with backend API routes separated", () => {
    for (const prefix of ["", "src"]) {
      const hld = buildHLD(makeNextJsRepo(prefix));
      expect(validateHLD(hld).valid).toBe(true);
      assertValidMermaidFlowchart(hld.mermaid);
      expect(hld.runtimes.map((r) => r.id)).toEqual(["frontend", "backend_node"]);
      expect(hld.externalServices).toEqual(["Supabase", "Upstash Redis"]);
      expect(hld.mermaid).not.toContain("sg_external");
      expect(hld.mermaid).not.toContain("authService.test.ts");
    }
  });

  it("preserves meaningful __init__.py and __main__.py with exports/logic", () => {
    const repo = makeBaseRepo({
      dependencyGraph: {
        "pkg/__init__.py": ["pkg/core.py"],
        "pkg/__main__.py": ["pkg/core.py"],
        "pkg/core.py": [],
      },
      symbolIndex: {
        "pkg/__init__.py": "Client, create_client",
        "pkg/__main__.py": "main",
        "pkg/core.py": "run",
      },
    });
    const hld = buildHLD(repo);
    const lld = buildLLD(repo);
    expect(validateHLD(hld).valid).toBe(true);
    expect(validateLLD(lld).valid).toBe(true);
    assertValidMermaidFlowchart(hld.mermaid);
    assertValidMermaidClassDiagram(lld.mermaid);
    expect(hld.foldedTrivialCount).toBe(0);
    expect(lld.modules.map((m) => m.name)).toContain("__init__.py");
    expect(lld.modules.map((m) => m.name)).toContain("__main__.py");
  });

  it("produces valid Mermaid syntax for unusual filenames, duplicates, and larger repos", () => {
    const graph: Record<string, string[]> = {};
    const symbols: Record<string, string> = {};

    // Special chars, leading digits, reserved keywords, duplicate basenames
    const specialFiles = [
      "src/app/(marketing)/[slug]/page.tsx",
      "src/app/api/v1/end/route.ts",
      "src/components/123-widget.tsx",
      "src/lib/default.ts",
      "src/services/a/handler.ts",
      "src/services/b/handler.ts",
    ];
    specialFiles.forEach((f, i) => {
      graph[f] = i > 0 ? [specialFiles[i - 1]] : [];
      symbols[f] = `fn_${i}, Export${i}`;
    });

    // Add 40 additional files across layers
    for (let i = 0; i < 40; i++) {
      const f = i % 2 === 0 ? `backend/services/svc_${i}.py` : `frontend/components/Comp${i}.tsx`;
      graph[f] = i >= 2 ? [i % 2 === 0 ? `backend/services/svc_${i - 2}.py` : `frontend/components/Comp${i - 2}.tsx`] : [];
      symbols[f] = `handle_${i}, Model${i}`;
    }

    const repo = makeBaseRepo({
      dependencyGraph: graph,
      symbolIndex: symbols,
      entryPoints: ["src/app/(marketing)/[slug]/page.tsx"],
    });

    const hld = buildHLD(repo);
    const lld = buildLLD(repo, { maxModules: 12 });
    expect(validateHLD(hld).valid).toBe(true);
    expect(validateLLD(lld).valid).toBe(true);
    assertValidMermaidFlowchart(hld.mermaid);
    assertValidMermaidClassDiagram(lld.mermaid);
  });

  it("handles empty repos gracefully", () => {
    const hld = buildHLD(makeBaseRepo());
    expect(hld.isEmpty).toBe(true);
    expect(validateHLD(hld).valid).toBe(true);
    assertValidMermaidFlowchart(hld.mermaid);
  });
});

describe("buildLLD multi-stack regression", () => {
  it("groups namespaces by runtime, marks private `_` helpers with `-`, uses `..>`, and excludes empty markers", () => {
    const lld = buildLLD(makeFullstackFastApiReactRepo(), { maxModules: 12 });
    expect(validateLLD(lld).valid).toBe(true);
    assertValidMermaidClassDiagram(lld.mermaid);

    expect(lld.mermaid).toContain("namespace Frontend");
    expect(lld.mermaid).toContain("namespace BackendPython");
    expect(lld.mermaid).toContain("<<client>>");
    expect(lld.mermaid).toContain("<<client-store>>");
    expect(lld.mermaid).toContain("<<repository>>");
    expect(lld.mermaid).toContain("<<schema>>");
    expect(lld.mermaid).toContain("+parse_goal()");
    expect(lld.mermaid).toContain("-_validate_llm()");
    expect(lld.mermaid).toContain("..>");
    expect(lld.mermaid).not.toContain(": imports");
    expect(lld.mermaid).not.toContain("version");
    expect(lld.mermaid).not.toContain("__init__");
    expect(lld.manifest.foldedTrivialCount).toBe(2);
    expect(lld.manifest.shownCount).toBe(lld.modules.length);

    const pubIdx = lld.mermaid.indexOf("+parse_goal()");
    const privIdx = lld.mermaid.indexOf("-_validate_llm()");
    expect(pubIdx).toBeGreaterThan(-1);
    expect(privIdx).toBeGreaterThan(pubIdx);
  });

  it("emits an accurate truncation manifest when capped below candidate count", () => {
    const lld = buildLLD(makeFullstackFastApiReactRepo(), { maxModules: 6 });
    expect(validateLLD(lld).valid).toBe(true);
    assertValidMermaidClassDiagram(lld.mermaid);
    expect(lld.manifest.shownCount).toBe(6);
    expect(lld.manifest.omittedCount).toBe(lld.manifest.totalCandidateCount - 6);
    expect(Object.keys(lld.manifest.omittedByLayer).length).toBeGreaterThan(0);
  });

  it("handles missing symbols without synthetic imports/dependents fields", () => {
    const lld = buildLLD(makeNextJsRepo(), { maxModules: 10 });
    expect(validateLLD(lld).valid).toBe(true);
    assertValidMermaidClassDiagram(lld.mermaid);
    expect(lld.mermaid).not.toContain("+int imports =");
    expect(lld.mermaid).not.toContain("+int dependents =");
  });
});
