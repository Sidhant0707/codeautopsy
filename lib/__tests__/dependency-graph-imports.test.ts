// lib/__tests__/dependency-graph-imports.test.ts
import { buildDependencyGraph, extractJsSpecifiers, stripJsComments } from "../dependency-graph";

describe("extractJsSpecifiers", () => {
  const src = `
import React from "react";
import type { Props } from "./types";
import { type A, type B } from "./only-types";
import { type C, value } from "./mixed";
export * from "./barrel";
import "./side-effect.css";
const Lazy = dynamic(() => import("./Lazy"));
const legacy = require("./legacy");
// import "./commented-out";
/* import { x } from "./block-commented"; */
const url = "http://example.com/*not a comment*/";
`;

  it("finds static, type, re-export, side-effect, dynamic and require imports", () => {
    expect(extractJsSpecifiers(src)).toEqual([
      "react", "./types", "./only-types", "./mixed", "./barrel", "./side-effect.css", "./Lazy", "./legacy",
    ]);
  });

  it("with runtimeOnly, drops type-only and dynamic imports", () => {
    expect(extractJsSpecifiers(src, true)).toEqual([
      "react", "./mixed", "./barrel", "./side-effect.css", "./legacy",
    ]);
  });

  it("strips comments but keeps strings", () => {
    expect(stripJsComments('a // b\n"c // d" /* e */ f')).toBe('a  \n"c // d"   f');
  });
});

describe("buildDependencyGraph", () => {
  it("resolves aliases, .js→.ts, index files, workspace packages and Python", () => {
    const files = [
      { path: "tsconfig.json", content: `{ "compilerOptions": { "paths": { "@/*": ["./*"] } }, "include": ["**/*.ts"] }` },
      { path: "packages/ui/package.json", content: `{ "name": "@acme/ui", "main": "./src/index.ts" }` },
      { path: "packages/ui/src/index.ts", content: `export * from "./button.js";` },
      { path: "packages/ui/src/button.ts", content: `export const Button = 1;` },
      { path: "app/page.tsx", content: `import { cn } from "@/lib/utils";\nimport { Button } from "@acme/ui";\nimport { Card } from "@acme/ui/src/card";` },
      { path: "lib/utils/index.ts", content: `export const cn = 1;` },
      { path: "packages/ui/src/card.tsx", content: `export const Card = 1;` },
      { path: "api/main.py", content: `from api import db` },
      { path: "api/__init__.py", content: `` },
      { path: "api/db.py", content: `` },
    ];
    const graph = buildDependencyGraph(files, files.map((f) => f.path));
    expect(graph["app/page.tsx"].sort()).toEqual(["lib/utils/index.ts", "packages/ui/src/card.tsx", "packages/ui/src/index.ts"]);
    expect(graph["packages/ui/src/index.ts"]).toEqual(["packages/ui/src/button.ts"]);
    // Importing api.db also runs the package's __init__.py, so both are edges.
    expect(graph["api/main.py"].sort()).toEqual(["api/__init__.py", "api/db.py"]);
    expect(graph["tsconfig.json"]).toBeUndefined();
  });

  it("runtimeOnly ignores type-only edges, so type cycles don't count", () => {
    const files = [
      { path: "a.ts", content: `import { b } from "./b";` },
      { path: "b.ts", content: `import type { A } from "./a";\nexport const b = 1;` },
    ];
    const all = files.map((f) => f.path);
    expect(buildDependencyGraph(files, all)["b.ts"]).toEqual(["a.ts"]);
    expect(buildDependencyGraph(files, all, { runtimeOnly: true })["b.ts"]).toEqual([]);
  });
});
