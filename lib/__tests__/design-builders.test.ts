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
        { file: "backend/app/services/goal_parser.py", role: "Goal parser", why_it_exists: "Parses user goals" },
      ],
      onboarding_guide: [],
      blast_radius: [],
    },
    dependencyGraph: {
      "frontend/app/page.tsx": ["frontend/components/RoadmapTimeline.tsx", "frontend/lib/api.ts"],
      "frontend/components/RoadmapTimeline.tsx": ["frontend/lib/localStorage.ts"],
      "frontend/lib/api.ts": ["frontend/lib/env.ts"],
      "frontend/lib/localStorage.ts": [],
      "frontend/lib/env.ts": [],
      "backend/app/__init__.py": [],
      "backend/app/version.py": [],
      "backend/app/main.py": ["backend/app/api/explain.py"],
      "backend/app/api/explain.py": ["backend/app/services/xai.py", "backend/app/schemas.py"],
      "backend/app/api/feedback.py": ["backend/app/services/feedback.py"],
      "backend/app/services/feedback.py": ["backend/app/schemas.py"],
      "backend/app/services/goal_parser.py": ["backend/app/services/embedding_service.py", "backend/app/services/db.py"],
      "backend/app/services/xai.py": ["backend/app/services/db.py", "backend/app/version.py"],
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
      "frontend/lib/localStorage.ts": "listSavedRoadmaps, getActiveRoadmapId, STORAGE_KEY",
      "frontend/lib/env.ts": "getApiBaseUrl, AppConfig",
      "backend/app/main.py": "app, create_app",
      "backend/app/api/explain.py": "explain_endpoint",
      "backend/app/services/goal_parser.py": "_validate_llm, _get_context, parse_goal, LLMGoalOutput",
      "backend/app/services/xai.py": "_template_fallback, generate_explanation, LLMExplanationOutput",
      "backend/app/services/embedding_service.py": "_l2_normalize, encode_texts, encode_text",
      "backend/app/services/db.py": "TaxonomyStore",
      "backend/app/schemas.py": "GoalParseRequest, GoalParseResponse, RoadmapStep",
      "backend/app/version.py": "VERSION",
    },
  });
}

function makeNextJsRepo(): RepoData {
  return makeBaseRepo({
    owner: "acme",
    repo: "next-saas",
    entryPoints: ["app/page.tsx"],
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
      "app/page.tsx": ["components/Dashboard.tsx", "app/api/users/route.ts"],
      "components/Dashboard.tsx": ["lib/utils/format.ts"],
      "app/api/users/route.ts": ["lib/services/authService.ts", "lib/db/users.ts"],
      "lib/services/authService.ts": ["lib/db/users.ts", "lib/utils/format.ts"],
      "lib/db/users.ts": [],
      "lib/utils/format.ts": [],
      "lib/__tests__/authService.test.ts": ["lib/services/authService.ts"],
    },
    symbolIndex: {
      "app/page.tsx": "HomePage",
      "app/api/users/route.ts": "GET, POST",
      "lib/services/authService.ts": "AuthService, verifySession, DEFAULT_TTL",
      "lib/db/users.ts": "findUserById, createUser",
      "lib/utils/format.ts": "formatDate",
    },
  });
}

describe("layers & runtime helpers", () => {
  it("separates frontend and backend runtimes cleanly", () => {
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

  it("folds trivial markers, pluralizes accurately, and sanitizes Mermaid tokens", () => {
    expect(isTrivialModuleFile("backend/app/__init__.py")).toBe(true);
    expect(isTrivialModuleFile("backend/app/version.py")).toBe(true);
    expect(isTrivialModuleFile("backend/app/main.py")).toBe(false);
    expect(pluralize(1, "file")).toBe("1 file");
    expect(pluralize(3, "file")).toBe("3 files");
    expect(sanitizeMermaidId("123-foo/bar.ts")).toBe("n_123_foo_bar_ts");
    expect(sanitizeMermaidId("namespace")).toBe("m_namespace");
    expect(sanitizeMermaidLabel('a "b" [c] {d}\ne')).toBe("a b c d e");
  });
});

describe("buildHLD multi-stack regression", () => {
  it("isolates FastAPI + React into separate runtime islands with zero cross-stack mixing", () => {
    const hld = buildHLD(makeFullstackFastApiReactRepo());
    const validation = validateHLD(hld);

    expect(validation.valid).toBe(true);
    expect(hld.runtimes.map((r) => r.id)).toEqual(["frontend", "backend_python"]);
    expect(hld.foldedTrivialCount).toBe(2); // __init__.py + version.py
    expect(hld.excludedNonCodeCount).toBe(3); // run_v2_experiments.py + test_api.py + seed_skills.json
    expect(hld.mermaid).toContain("subgraph rt_frontend");
    expect(hld.mermaid).toContain("subgraph rt_backend_python");
    expect(hld.mermaid).toContain("HTTP / API boundary");
    expect(hld.mermaid).not.toContain("__init__.py");
    expect(hld.mermaid).not.toContain("version.py");
    expect(hld.mermaid).not.toContain("run_v2_experiments.py");
    expect(hld.mermaid).not.toContain("1 files");
    expect(hld.externalServices).toEqual(["Groq LLM"]);

    // services/feedback.py must land in service, api/feedback.py in api
    const pyService = hld.layers.find((l) => l.key === "backend_python_service");
    const pyApi = hld.layers.find((l) => l.key === "backend_python_api");
    expect(pyService).toBeDefined();
    expect(pyApi).toBeDefined();
    expect(pyApi!.topFileLabels.filter((x) => x === "feedback.py").length).toBeLessThanOrEqual(1);
  });

  it("handles a pure Next.js app and attaches external services", () => {
    const hld = buildHLD(makeNextJsRepo());
    expect(validateHLD(hld).valid).toBe(true);
    expect(hld.externalServices).toEqual(["Supabase", "Upstash Redis"]);
    expect(hld.mermaid).not.toContain("authService.test.ts");
  });

  it("handles empty repos gracefully", () => {
    const hld = buildHLD(makeBaseRepo());
    expect(hld.isEmpty).toBe(true);
    expect(validateHLD(hld).valid).toBe(true);
  });
});

describe("buildLLD multi-stack regression", () => {
  it("groups namespaces by runtime, marks private `_` helpers with `-`, uses `..>`, and excludes trivial files", () => {
    const lld = buildLLD(makeFullstackFastApiReactRepo(), { maxModules: 12 });
    const validation = validateLLD(lld);

    expect(validation.valid).toBe(true);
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

    // Public symbol must appear before private `_` helper inside goal_parser
    const pubIdx = lld.mermaid.indexOf("+parse_goal()");
    const privIdx = lld.mermaid.indexOf("-_validate_llm()");
    expect(pubIdx).toBeGreaterThan(-1);
    expect(privIdx).toBeGreaterThan(pubIdx);
  });

  it("emits an accurate truncation manifest when capped below candidate count", () => {
    const lld = buildLLD(makeFullstackFastApiReactRepo(), { maxModules: 6 });
    expect(validateLLD(lld).valid).toBe(true);
    expect(lld.manifest.shownCount).toBe(6);
    expect(lld.manifest.omittedCount).toBe(
      lld.manifest.totalCandidateCount - 6,
    );
    expect(Object.keys(lld.manifest.omittedByLayer).length).toBeGreaterThan(0);
  });

  it("handles missing symbols without synthetic imports/dependents fields", () => {
    const lld = buildLLD(makeNextJsRepo(), { maxModules: 10 });
    expect(validateLLD(lld).valid).toBe(true);
    expect(lld.mermaid).not.toContain("+int imports =");
    expect(lld.mermaid).not.toContain("+int dependents =");
  });
});
