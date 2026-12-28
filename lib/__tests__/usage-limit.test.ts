// lib/__tests__/usage-limit.test.ts
import { checkAutopsyLimit, getUsageCount, markRanToday, ranToday } from "../usage";
import type { SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown> & { table: string; user_id: string; created_at: string };

/** Enough of Supabase's query builder for lib/usage.ts, over rows in memory. */
function fakeSupabase(rows: Row[], plan = "free"): SupabaseClient {
  return {
    from(table: string) {
      const filters: [string, string, unknown][] = [];
      const chain = {
        select: () => chain,
        limit: () => chain,
        eq: (col: string, v: unknown) => (filters.push(["eq", col, v]), chain),
        gte: (col: string, v: unknown) => (filters.push(["gte", col, v]), chain),
        single: () => Promise.resolve({ data: { plan_tier: plan }, error: null }),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
          Promise.resolve({
            data: rows.filter(
              (r) => r.table === table && filters.every(([op, c, v]) => (op === "eq" ? r[c] === v : String(r[c]) >= String(v))),
            ),
            error: null,
          }).then(res, rej),
      };
      return chain;
    },
  } as unknown as SupabaseClient;
}

const today = new Date().toISOString();
const yesterday = new Date(Date.now() - 36 * 3600 * 1000).toISOString();
const analysis = (repo: string, sha = "s1", created_at = today): Row => ({
  table: "analyses", user_id: "u1", repo_name: repo, commit_sha: sha, created_at,
});

describe("the daily autopsy count", () => {
  it("counts a repo once a day however often it's reloaded", async () => {
    const rows = [analysis("a/one"), analysis("a/one"), analysis("a/one"), analysis("a/two")];
    expect(await getUsageCount(fakeSupabase(rows), "u1")).toBe(2);
  });

  it("lets a reload through at the limit, and stops a new repo", async () => {
    const rows = ["a/1", "a/2", "a/3", "a/4", "a/5"].map((r) => analysis(r));
    const reload = await checkAutopsyLimit(fakeSupabase(rows), "u1", "someone@example.com", { repo: "A/3" });
    expect(reload).toMatchObject({ allowed: true, repeat: true, used: 5, limit: 5 });

    const fresh = await checkAutopsyLimit(fakeSupabase(rows), "u1", "someone@example.com", { repo: "a/6" });
    expect(fresh).toMatchObject({ allowed: false, repeat: false, used: 5 });
  });

  it("doesn't count yesterday's repos, and a repo run again today counts once", async () => {
    const rows = [analysis("a/old", "s0", yesterday)];
    const again = await checkAutopsyLimit(fakeSupabase(rows), "u1", undefined, { repo: "a/old" });
    expect(again).toMatchObject({ allowed: true, repeat: false, used: 0 });
  });

  it("knows which snapshots were already saved today, so a reload adds no row", async () => {
    const check = await checkAutopsyLimit(fakeSupabase([analysis("a/one", "abc")]), "u1", undefined, { repo: "a/one" });
    expect(check.today?.commits.has("a/one@abc")).toBe(true);
    expect(check.today?.commits.has("a/one@def")).toBe(false);
  });

  it("counts each pull request once, next to repos", async () => {
    const pr = (n: number | string): Row => ({ table: "pr_analyses", user_id: "u1", repo_name: "A/B", pr_number: n, created_at: today });
    const rows = [analysis("a/b"), pr(7), pr(7), pr(8)];
    expect(await getUsageCount(fakeSupabase(rows), "u1")).toBe(3);
    const rescan = await checkAutopsyLimit(fakeSupabase(rows), "u1", undefined, { pr: "a/b#7" });
    expect(rescan.repeat).toBe(true);
  });

  it("gives Specialist users 100", async () => {
    const rows = ["a/1", "a/2", "a/3", "a/4", "a/5"].map((r) => analysis(r));
    const check = await checkAutopsyLimit(fakeSupabase(rows, "pro"), "u1", undefined, { repo: "a/6" });
    expect(check).toMatchObject({ allowed: true, limit: 100 });
  });
});

describe("repeat markers (signed-out visitors, unsaved runs)", () => {
  function fakeRedis() {
    const keys = new Map<string, number>();
    return {
      keys,
      exists: async (k: string) => (keys.has(k) ? 1 : 0),
      set: async (k: string, _v: string, { ex }: { ex: number }) => void keys.set(k, ex),
    };
  }

  it("remembers a visitor's repo for the rest of the UTC day", async () => {
    const r = fakeRedis();
    const at = new Date("2026-12-28T15:00:00Z");
    expect(await ranToday(r, "1.2.3.4", "a/b", at)).toBe(false);
    await markRanToday(r, "1.2.3.4", "A/B", at);
    expect(await ranToday(r, "1.2.3.4", "a/b", at)).toBe(true);
    expect(await ranToday(r, "5.6.7.8", "a/b", at)).toBe(false);
    expect(await ranToday(r, "1.2.3.4", "a/b", new Date("2026-12-29T00:00:01Z"))).toBe(false);
    // Kept 9 h (to midnight UTC) plus an hour.
    expect([...r.keys.values()][0]).toBe(10 * 3600);
  });

  it("counts the run when Redis can't be reached", async () => {
    const down = { exists: async () => { throw new Error("down"); }, set: async () => { throw new Error("down"); } };
    jest.spyOn(console, "error").mockImplementation(() => {});
    expect(await ranToday(down, "ip", "a/b")).toBe(false);
    await expect(markRanToday(down, "ip", "a/b")).resolves.toBeUndefined();
  });
});
