// lib/__tests__/github-token-check.test.ts
import { clearTokenChecks, firstAcceptedToken, GITHUB_SIGN_IN, rejectedTokensMessage } from "../github/token-check";
import { resolveRepoAccess } from "../github/repo-access";

// GitHub stand-in: "good-*" tokens are accepted, "down" fails at the network, the rest get 401.
const realFetch = globalThis.fetch;
let calls = 0;
function mockGitHub() {
  calls = 0;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls++;
    const auth = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? "");
    if (auth === "Bearer down") throw new TypeError("fetch failed");
    return new Response("{}", { status: auth.startsWith("Bearer good") ? 200 : 401 });
  }) as typeof fetch;
}
function restore() {
  globalThis.fetch = realFetch;
  clearTokenChecks();
}

describe("firstAcceptedToken", () => {
  it("skips tokens GitHub rejects and reports them", async () => {
    mockGitHub();
    try {
      const picked = await firstAcceptedToken([
        { token: "expired", source: GITHUB_SIGN_IN },
        { token: undefined, source: "UNSET" },
        { token: " good-1 \r", source: "GITHUB_FALLBACK_TOKEN" },
        { token: "good-2", source: "GITHUB_TOKEN" },
      ]);
      expect(picked).toEqual({ token: "good-1", source: "GITHUB_FALLBACK_TOKEN", rejected: [GITHUB_SIGN_IN] });
      expect(calls).toBe(2);
    } finally {
      restore();
    }
  });

  it("returns no token when every one is rejected", async () => {
    mockGitHub();
    try {
      const picked = await firstAcceptedToken([
        { token: "old-1", source: "GITHUB_FALLBACK_TOKEN" },
        { token: "old-2", source: "GITHUB_TOKEN" },
      ]);
      expect(picked).toEqual({ rejected: ["GITHUB_FALLBACK_TOKEN", "GITHUB_TOKEN"] });
      const message = rejectedTokensMessage(picked.rejected);
      expect(message.includes("GITHUB_FALLBACK_TOKEN, GITHUB_TOKEN")).toBe(true);
      expect(message.includes("sign out")).toBe(false);
      expect(rejectedTokensMessage([GITHUB_SIGN_IN]).includes("sign out")).toBe(true);
    } finally {
      restore();
    }
  });

  it("treats network trouble as accepted and remembers verdicts", async () => {
    mockGitHub();
    try {
      expect((await firstAcceptedToken([{ token: "down", source: "A" }])).token).toBe("down");
      await firstAcceptedToken([{ token: "old", source: "B" }]);
      await firstAcceptedToken([{ token: "old", source: "B" }]);
      expect(calls).toBe(2);
    } finally {
      restore();
    }
  });
});

describe("resolveRepoAccess without the GitHub App", () => {
  const saved = { ...process.env };
  function setEnv(vars: Record<string, string | undefined>) {
    for (const k of ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_FALLBACK_TOKEN", "GITHUB_TOKEN"]) delete process.env[k];
    Object.assign(process.env, vars);
  }

  it("falls back to the next accepted token for public repos", async () => {
    mockGitHub();
    setEnv({ GITHUB_FALLBACK_TOKEN: "revoked", GITHUB_TOKEN: "good-env" });
    try {
      const access = await resolveRepoAccess("owner", "repo", { isPro: false, isAdmin: false, userToken: "stale" });
      expect(access).toEqual({ ok: true, token: "good-env", via: "fallback", isPrivate: null });
    } finally {
      process.env = { ...saved };
      restore();
    }
  });

  it("explains which tokens were rejected when none works", async () => {
    mockGitHub();
    setEnv({ GITHUB_FALLBACK_TOKEN: "revoked" });
    try {
      const access = await resolveRepoAccess("owner", "repo", { isPro: false, isAdmin: false });
      expect(access).toMatchObject({ ok: false, code: "GITHUB_TOKEN_REJECTED", status: 503 });
      if (!access.ok) expect(access.message.includes("GITHUB_FALLBACK_TOKEN")).toBe(true);
    } finally {
      process.env = { ...saved };
      restore();
    }
  });

  it("uses the sign-in token while GitHub accepts it", async () => {
    mockGitHub();
    setEnv({ GITHUB_FALLBACK_TOKEN: "good-env" });
    try {
      const access = await resolveRepoAccess("owner", "repo", { isPro: false, isAdmin: false, userToken: "good-user" });
      expect(access).toEqual({ ok: true, token: "good-user", via: "user", isPrivate: null });
    } finally {
      process.env = { ...saved };
      restore();
    }
  });
});
