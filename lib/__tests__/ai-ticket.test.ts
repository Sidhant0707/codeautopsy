// lib/__tests__/ai-ticket.test.ts
import { AI_TICKET_TTL_MS, issueAiTicket, readAiTicket, sharedSummaryKey, ticketCovers } from "../ai-ticket";

const originalEnv = process.env;

beforeEach(() => {
  process.env = { ...originalEnv, SUPABASE_SERVICE_KEY: "test-service-key" };
  delete process.env.AI_TICKET_SECRET;
});

afterAll(() => {
  process.env = originalEnv;
});

describe("AI passes from /api/analyze", () => {
  it("covers the repo and commit it was issued for, signed in or not", () => {
    const anon = readAiTicket(issueAiTicket({ repoName: "Harsh-Space/Skillo", commitSha: "abc123" }));
    expect(anon).not.toBeNull();
    expect(ticketCovers(anon!, { repoName: "harsh-space/skillo", commitSha: "abc123" })).toBe(true);
    // A signed-out pass still works if the visitor signs in on the way.
    expect(ticketCovers(anon!, { repoName: "harsh-space/skillo", commitSha: "abc123", userId: "u1" })).toBe(true);

    const mine = readAiTicket(issueAiTicket({ repoName: "a/b", commitSha: "c", userId: "u1" }));
    expect(ticketCovers(mine!, { repoName: "a/b", commitSha: "c", userId: "u1" })).toBe(true);
  });

  it("doesn't cover another repo, another commit or another user", () => {
    const t = readAiTicket(issueAiTicket({ repoName: "a/b", commitSha: "c", userId: "u1" }))!;
    expect(ticketCovers(t, { repoName: "a/other", commitSha: "c", userId: "u1" })).toBe(false);
    expect(ticketCovers(t, { repoName: "a/b", commitSha: "d", userId: "u1" })).toBe(false);
    expect(ticketCovers(t, { repoName: "a/b", commitSha: "c", userId: "u2" })).toBe(false);
    expect(ticketCovers(t, { repoName: "a/b", commitSha: "c" })).toBe(false);
    expect(ticketCovers(t, { repoName: undefined, commitSha: "c", userId: "u1" })).toBe(false);
  });

  it("refuses expired, altered, foreign and malformed passes", () => {
    const now = 1_000_000;
    const token = issueAiTicket({ repoName: "a/b", commitSha: "c" }, now);
    expect(readAiTicket(token, now + AI_TICKET_TTL_MS - 1)).not.toBeNull();
    expect(readAiTicket(token, now + AI_TICKET_TTL_MS)).toBeNull();

    const [payload, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ r: "x/y", c: "c", u: null, exp: now + 1e9, j: "j" })).toString("base64url");
    expect(readAiTicket(`${forged}.${sig}`, now)).toBeNull();
    expect(readAiTicket(`${payload}.${sig}x`, now)).toBeNull();
    expect(readAiTicket(`${payload}.${sig}.extra`, now)).toBeNull();

    // Signed with another key (another deployment) doesn't pass.
    process.env.AI_TICKET_SECRET = "another-key";
    expect(readAiTicket(token, now)).toBeNull();

    for (const bad of [undefined, null, 42, "", "nodot", "a.b", "x".repeat(2000)]) {
      expect(readAiTicket(bad, now)).toBeNull();
    }
  });

  it("shares summaries of public repos only, by repo and commit", () => {
    const pub = readAiTicket(issueAiTicket({ repoName: "A/B", commitSha: "c1", isPrivate: false }))!;
    const other = readAiTicket(issueAiTicket({ repoName: "a/b", commitSha: "c1", userId: "u2", isPrivate: false }))!;
    expect(sharedSummaryKey(pub)).toBe("ai-summary:v1:a/b:c1");
    expect(sharedSummaryKey(other)).toBe(sharedSummaryKey(pub));

    expect(sharedSummaryKey(readAiTicket(issueAiTicket({ repoName: "a/b", commitSha: "c1", isPrivate: true }))!)).toBeNull();
    // Not told it's public: treated as private.
    expect(sharedSummaryKey(readAiTicket(issueAiTicket({ repoName: "a/b", commitSha: "c1" }))!)).toBeNull();
  });

  it("gives each pass its own id, so uses are counted per autopsy", () => {
    const a = readAiTicket(issueAiTicket({ repoName: "a/b", commitSha: "c" }))!;
    const b = readAiTicket(issueAiTicket({ repoName: "a/b", commitSha: "c" }))!;
    expect(a.j).not.toBe(b.j);
  });
});
