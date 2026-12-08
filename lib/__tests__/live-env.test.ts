import { groupEnv, isSettable, parseDotenv, redactValues } from "../live/env";
import type { LiveEnvStatus, LiveRawEvent } from "../live/types";

describe("pasting a .env file", () => {
  it("reads names and values the way dotenv does", () => {
    const text = [
      "# Supabase",
      "NEXT_PUBLIC_SUPABASE_URL=https://abc.supabase.co",
      'export NEXT_PUBLIC_SUPABASE_ANON_KEY="eyJhbGciOi.payload.sig"',
      "STRIPE_KEY='sk_test_123' ",
      "PLAIN=value # a comment",
      'PRIVATE_KEY="-----BEGIN KEY-----',
      "abc",
      '-----END KEY-----"',
      'ESCAPED="line1\\nline2"',
      "EMPTY=",
      "not a setting",
    ].join("\r\n");
    expect(parseDotenv(text)).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "eyJhbGciOi.payload.sig",
      STRIPE_KEY: "sk_test_123",
      PLAIN: "value",
      PRIVATE_KEY: "-----BEGIN KEY-----\nabc\n-----END KEY-----",
      ESCAPED: "line1\nline2",
      EMPTY: "",
    });
  });

  it("leaves out names the sandbox sets itself", () => {
    expect(isSettable("NEXT_PUBLIC_SUPABASE_URL")).toBe(true);
    for (const name of ["PORT", "NODE_ENV", "NODE_OPTIONS", "PATH", "CA_TOKEN", "LD_PRELOAD", "1BAD", "has-dash"]) expect(isSettable(name)).toBe(false);
  });
});

describe("hiding given values", () => {
  const secret = "not-a-real-key-0123456789abcdefghijklmnopqrstuv";
  it("masks a value wherever it appears in recorded events, including cut-off copies", () => {
    const events: LiveRawEvent[] = [
      { k: "start", id: "1", a: { key: secret, url: "https://x.supabase.co" } },
      { k: "end", id: "1", r: secret.slice(0, 30) + "…" },
      { k: "error", message: `bad key ${secret}!` },
    ];
    const out = redactValues(events, [secret, "abc"]);
    const json = JSON.stringify(out);
    expect(json.includes(secret.slice(0, 24))).toBe(false);
    expect(out[0].a).toEqual({ key: "••••••", url: "https://x.supabase.co" });
    expect(out[1].r).toBe("••••••…");
    expect(out[2].message).toBe("bad key ••••••!");
  });

  it("leaves events alone when nothing matches or no values were given", () => {
    const events: LiveRawEvent[] = [{ k: "start", id: "1", a: { q: "hello" } }];
    expect(redactValues(events, [])).toBe(events);
    expect(redactValues(events, [secret])).toBe(events);
  });

  it("matches values that need escaping in JSON", () => {
    const tricky = 'pa"ss\\word-123456';
    const out = redactValues([{ k: "error", message: `x ${tricky} y` }] as LiveRawEvent[], [tricky]);
    expect(out[0].message).toBe("x •••••• y");
  });
});

describe("grouping settings for the panel", () => {
  const status: LiveEnvStatus = {
    canRestart: true,
    restarting: false,
    restarts: 0,
    vars: [
      { name: "NEXT_PUBLIC_SUPABASE_ANON_KEY", status: "missing", uses: ["lib/supabase.ts:6"], public: true },
      { name: "NEXT_PUBLIC_SUPABASE_URL", status: "example", uses: ["lib/supabase.ts:5"], public: true },
      { name: "GROQ_API_KEY", status: "missing", uses: ["app/api/chat/route.ts:9"], public: false },
      { name: "DATABASE_URL", status: "repo", uses: [], public: false },
      { name: "STRIPE_KEY", status: "provided", uses: [], public: false },
    ],
  };

  it("puts what the running app asked for first, then the rest, then what's set", () => {
    const g = groupEnv(status, [
      { name: "NEXT_PUBLIC_SUPABASE_ANON_KEY", file: "lib/supabase.ts", line: 6, side: "browser" },
      { name: "SENTRY_DSN", file: "lib/sentry.ts", line: 2, side: "server" },
      { name: "STRIPE_KEY", file: "lib/pay.ts", line: 1, side: "server" },
    ]);
    expect(g.needed.map((r) => r.name)).toEqual(["NEXT_PUBLIC_SUPABASE_ANON_KEY", "SENTRY_DSN"]);
    expect(g.needed[1]).toMatchObject({ status: "missing", uses: ["lib/sentry.ts:2"], public: false });
    expect(g.other.map((r) => r.name)).toEqual(["GROQ_API_KEY", "NEXT_PUBLIC_SUPABASE_URL"]);
    expect(g.set.map((r) => r.name)).toEqual(["DATABASE_URL", "STRIPE_KEY"]);
  });

  it("works before the sandbox has reported anything", () => {
    expect(groupEnv(undefined, [])).toEqual({ needed: [], other: [], set: [] });
  });
});
