// lib/__tests__/chat-retrieval.test.ts
import { buildExcerpt, extractSymbols, queryTerms, rankFilesForQuestion, stem } from "../chat/retrieval";
import { buildChatPrompt, parseChatRepo, parseInlineFiles } from "../chat/context";

describe("queryTerms", () => {
  it("stems words, drops stopwords and adds related terms", () => {
    const { weights, identifiers } = queryTerms("How are users rate limited when verifySession fails?");
    expect(weights.get("limit")).toBe(1);
    expect(weights.get("user")).toBe(1);
    expect(weights.has("how")).toBe(false);
    expect(weights.get("profil")).toBe(0.6); // synonym of user, stemmed
    expect(identifiers).toEqual(["verifySession"]);
  });

  it("stems both sides the same way", () => {
    expect(stem("routes")).toBe(stem("route"));
    expect(stem("routing")).toBe(stem("route"));
    expect(stem("exported")).toBe("export");
  });
});

describe("extractSymbols", () => {
  it("lists exported JS/TS names and top-level Python defs/classes", () => {
    expect(extractSymbols("a.ts", "export async function verifySession() {}\nexport const x = 1;\nfunction local() {}\nconst hidden = 2;")).toEqual(["verifySession", "x", "local"]);
    expect(extractSymbols("a.py", "class Blueprint:\n    def method(self): pass\ndef register(app): pass\n")).toEqual(["Blueprint", "register"]);
  });
});

describe("rankFilesForQuestion", () => {
  const index = {
    paths: [
      "app/api/webhooks/razorpay/route.ts",
      "app/api/checkout/route.ts",
      "lib/ratelimit.ts",
      "lib/session.ts",
      "lib/session.test.ts",
      "components/tools/EraserTool.tsx",
      ...Array.from({ length: 30 }, (_, i) => `components/tools/Tool${i}.tsx`),
      "README.md",
    ],
    symbols: { "lib/session.ts": "verifySession,getUser" },
    pageRank: { "lib/session.ts": 50 },
    graph: { "app/api/checkout/route.ts": ["lib/session.ts"] },
    entryPoints: ["app/api/checkout/route.ts"],
  };

  it("uses the folder name when the file name is generic", () => {
    expect(rankFilesForQuestion(index, "How does the razorpay webhook work?", 3)[0]).toBe("app/api/webhooks/razorpay/route.ts");
  });

  it("matches word forms and prefixes", () => {
    expect(rankFilesForQuestion(index, "How are requests rate limited?", 3)[0]).toBe("lib/ratelimit.ts");
  });

  it("finds a file by a function name typed in the question", () => {
    expect(rankFilesForQuestion(index, "where is verifySession?", 3)[0]).toBe("lib/session.ts");
  });

  it("weights rare words above common ones", () => {
    expect(rankFilesForQuestion(index, "how does the eraser tool work", 3)[0]).toBe("components/tools/EraserTool.tsx");
  });

  it("ranks tests below code unless tests are asked about", () => {
    const ranked = rankFilesForQuestion(index, "session handling", 5);
    expect(ranked.indexOf("lib/session.ts")).toBeLessThan(ranked.indexOf("lib/session.test.ts"));
    expect(rankFilesForQuestion(index, "session tests", 1)[0]).toBe("lib/session.test.ts");
  });

  it("falls back to entry points for general questions and never returns non-code files", () => {
    const ranked = rankFilesForQuestion(index, "explain the architecture", 2);
    expect(ranked[0]).toBe("app/api/checkout/route.ts");
    expect(ranked).not.toContain("README.md");
  });
});

describe("buildExcerpt", () => {
  const big = [
    "import { a } from './a';",
    ...Array.from({ length: 300 }, (_, i) => `const filler${i} = ${i};`),
    "export function signCookie(value: string) {",
    "  return hmac(secret, value);",
    "}",
    ...Array.from({ length: 300 }, (_, i) => `const more${i} = ${i};`),
  ].join("\n");

  it("returns small files whole with line numbers", () => {
    expect(buildExcerpt("a\nb", "x", 1000)).toBe("   1| a\n   2| b");
  });

  it("keeps the matching region of big files within the budget", () => {
    const out = buildExcerpt(big, "How is the cookie signed?", 1200);
    expect(out).toContain(" 302| export function signCookie");
    expect(out).toContain("   1| import { a }");
    expect(out.length).toBeLessThanOrEqual(1250);
  });
});

describe("chat context", () => {
  it("rejects unsafe repo input and caps files", () => {
    expect(parseChatRepo({ owner: "a/b", repo: "r", ref: "main", files: [] }, 5)).toBeNull();
    expect(parseChatRepo({ owner: "o", repo: "r", ref: "../x", files: [] }, 5)).toBeNull();
    const ok = parseChatRepo({ owner: "o", repo: "r", ref: "abc123", files: ["a.ts", "../etc/passwd", "/abs", "b.ts", "a.ts", "c.ts"] }, 2);
    expect(ok?.files).toEqual(["a.ts", "b.ts"]);
  });

  it("validates inline files", () => {
    expect(parseInlineFiles([{ path: "a.ts", content: "xyz" }, { path: "../b", content: "" }], 5, 2)).toEqual([{ path: "a.ts", content: "xy" }]);
  });

  it("builds a prompt within budget with the most relevant file first", () => {
    const files = [
      { path: "lib/session.ts", content: "export function verifySession() {}\n".repeat(200) },
      { path: "lib/other.ts", content: "export const other = 1;\n".repeat(200) },
    ];
    const { prompt, sources } = buildChatPrompt({ owner: "o", repo: "r" }, files, "verifySession", 3000);
    expect(sources).toEqual(["lib/session.ts", "lib/other.ts"]);
    const excerpts = prompt.slice(prompt.indexOf("CODE EXCERPTS:"));
    expect(excerpts.length).toBeLessThanOrEqual(3100);
    expect(excerpts.indexOf("lib/session.ts")).toBeLessThan(excerpts.indexOf("lib/other.ts"));
  });
});
