// lib/__tests__/github-app.test.ts
import { generateKeyPairSync, createVerify } from "node:crypto";
import { createAppJwt, normalizePrivateKey, resetGitHubAppCaches } from "../github/app";
import { githubUserIdOf, resolveRepoAccess } from "../github/repo-access";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

describe("createAppJwt", () => {
  it("signs an RS256 JWT GitHub accepts (iss, iat 60 s back, exp ≤ 10 min)", () => {
    const jwt = createAppJwt("12345", PEM, 1_000_000);
    const [h, p, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(p, "base64url").toString())).toEqual({ iat: 999_940, exp: 1_000_540, iss: "12345" });
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${h}.${p}`);
    expect(verifier.verify(publicKey, Buffer.from(sig, "base64url"))).toBe(true);
  });

  it("accepts keys pasted with \\n escapes or base64-encoded", () => {
    expect(normalizePrivateKey(PEM.replace(/\n/g, "\\n"))).toBe(PEM.trim());
    expect(normalizePrivateKey(Buffer.from(PEM).toString("base64"))).toBe(PEM.trim());
  });
});

describe("githubUserIdOf", () => {
  it("reads the GitHub identity, never user-editable metadata", () => {
    const user = {
      identities: [{ provider: "github", id: "999", identity_data: { provider_id: "4242" } }],
      user_metadata: { provider_id: "1", user_name: "someone-else" },
    };
    expect(githubUserIdOf(user as never)).toBe("4242");
    expect(githubUserIdOf({ identities: [{ provider: "email", id: "x", identity_data: {} }] } as never)).toBeUndefined();
    expect(githubUserIdOf(null)).toBeUndefined();
  });
});

describe("resolveRepoAccess", () => {
  const realFetch = global.fetch;
  let state: { installed: boolean; private: boolean; permission: string; login: string };
  const calls: string[] = [];

  beforeEach(() => {
    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = PEM;
    process.env.GITHUB_FALLBACK_TOKEN = "fallback-token";
    resetGitHubAppCaches();
    calls.length = 0;
    state = { installed: true, private: true, permission: "read", login: "alice" };
    global.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url.endsWith("/repos/acme/app/installation")) return state.installed ? json({ id: 77 }) : json({}, 404);
      if (url.endsWith("/app/installations/77/access_tokens")) {
        expect(JSON.parse(String(init?.body))).toEqual({ repositories: ["app"], permissions: { contents: "read", metadata: "read" } });
        return json({ token: "inst-token", expires_at: new Date(Date.now() + 3_600_000).toISOString() });
      }
      if (url.endsWith("/repos/acme/app")) return json({ private: state.private });
      if (url.endsWith("/user/4242")) return json({ login: state.login });
      if (url.endsWith(`/collaborators/${state.login}/permission`)) return json({ permission: state.permission });
      return json({}, 404);
    }) as typeof fetch;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  const pro = { githubUserId: "4242", isPro: true, isAdmin: false };

  it("uses the usual tokens when the app isn't installed", async () => {
    state.installed = false;
    expect(await resolveRepoAccess("acme", "app", pro)).toEqual({ ok: true, token: "fallback-token", via: "fallback", isPrivate: null });
  });

  it("reads public repos through the app without any user check", async () => {
    state.private = false;
    expect(await resolveRepoAccess("acme", "app", { isPro: false, isAdmin: false })).toMatchObject({ ok: true, token: "inst-token", isPrivate: false });
  });

  it("requires GitHub sign-in for private repos", async () => {
    expect(await resolveRepoAccess("acme", "app", { isPro: true, isAdmin: false })).toMatchObject({ ok: false, code: "SIGN_IN_WITH_GITHUB" });
  });

  it("refuses users without access to the private repo", async () => {
    state.permission = "none";
    expect(await resolveRepoAccess("acme", "app", pro)).toMatchObject({ ok: false, code: "NO_REPO_ACCESS", status: 403 });
  });

  it("requires the Specialist plan for private repos", async () => {
    expect(await resolveRepoAccess("acme", "app", { ...pro, isPro: false })).toMatchObject({ ok: false, code: "PRO_REQUIRED" });
    expect(await resolveRepoAccess("acme", "app", { ...pro, isPro: false, isAdmin: true })).toMatchObject({ ok: true, via: "app" });
  });

  it("gives a read-only, single-repo token to an authorised Pro user", async () => {
    expect(await resolveRepoAccess("acme", "app", pro)).toEqual({ ok: true, token: "inst-token", via: "app", isPrivate: true });
    expect(calls.some((c) => c.startsWith("POST") && c.includes("/access_tokens"))).toBe(true);
  });
});
