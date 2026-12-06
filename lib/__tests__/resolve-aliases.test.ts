// lib/__tests__/resolve-aliases.test.ts
import { buildAliasResolver, extractAliasesFromTsConfig, parseJsonc } from "../resolve-aliases";

// The tsconfig create-next-app generates. Its "**/*.ts" globs broke the old parser.
const NEXT_TSCONFIG = `{
  "compilerOptions": {
    "target": "ES2017",
    "paths": { "@/*": ["./*"] }
  },
  "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
  "exclude": ["node_modules"]
}`;

describe("parseJsonc", () => {
  it("parses the default Next.js tsconfig", () => {
    expect(extractAliasesFromTsConfig(NEXT_TSCONFIG)).toEqual({ "@/*": ["./*"] });
  });

  it("handles comments and trailing commas", () => {
    const text = `{
      // line comment
      "a": "http://x.dev/*not a comment*/", /* block */
      "b": [1, 2,],
    }`;
    expect(parseJsonc(text)).toEqual({ a: "http://x.dev/*not a comment*/", b: [1, 2] });
  });
});

describe("buildAliasResolver", () => {
  it("resolves @/ from the root tsconfig", () => {
    const resolve = buildAliasResolver([{ path: "tsconfig.json", content: NEXT_TSCONFIG }]);
    expect(resolve("@/lib/utils", "app/page.tsx")).toEqual(["lib/utils"]);
  });

  it("uses the nearest tsconfig and follows extends (monorepo)", () => {
    const resolve = buildAliasResolver([
      { path: "tsconfig.base.json", content: `{ "compilerOptions": { "baseUrl": ".", "paths": { "@shared/*": ["packages/shared/src/*"] } } }` },
      { path: "apps/web/tsconfig.json", content: `{ "compilerOptions": { "paths": { "~/*": ["./src/*"] } } }` },
      { path: "apps/api/tsconfig.json", content: `{ "extends": "../../tsconfig.base.json" }` },
    ]);
    expect(resolve("~/components/Button", "apps/web/src/app/page.tsx")).toEqual(["apps/web/src/components/Button"]);
    expect(resolve("@shared/date", "apps/api/src/index.ts")).toEqual(["packages/shared/src/date"]);
  });

  it("prefers the longest matching pattern", () => {
    const resolve = buildAliasResolver([
      { path: "tsconfig.json", content: `{ "compilerOptions": { "paths": { "@/*": ["src/*"], "@/ui/*": ["design/ui/*"] } } }` },
    ]);
    expect(resolve("@/ui/button", "src/a.ts")).toEqual(["design/ui/button"]);
  });

  it("falls back to @/ conventions when no tsconfig maps it", () => {
    const resolve = buildAliasResolver([]);
    expect(resolve("@/lib/x", "src/a.ts")).toEqual(["lib/x", "src/lib/x"]);
    expect(resolve("react", "src/a.ts")).toEqual([]);
  });
});
