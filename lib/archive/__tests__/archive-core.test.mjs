/**
 * Automated M1 tests for Archive core modules.
 * Runs with Node's built-in test runner + existing repo esbuild devDependency:
 *   node --test lib/archive/__tests__/archive-core.test.mjs
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import JSZip from "jszip";

const REPO_ROOT = process.cwd();
let tmpDir;
let validateGithubRepoUrl;
let BoundedBitmapDecoder;
let PlaybackMetricsRecorder;
let ProgressiveArchiveLoader;
let ARCHIVE_STILLS;
let ARCHIVE_MANIFEST_URL;
let classifyZipPath;
let isSecretBearingPath;
let prioritizeZipFiles;
let extractZipEntriesBounded;
let LIVE_DEMO_TRACES;
let LIVE_DEMO_META;

async function loadTsModule(relPath, outName) {
  const outfile = path.join(tmpDir, outName);
  await esbuild.build({
    entryPoints: [path.join(REPO_ROOT, relPath)],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    logLevel: "silent",
  });
  return import(pathToFileURL(outfile).href);
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ca-m1-test-"));
  ({ validateGithubRepoUrl } = await loadTsModule("lib/archive/validate-github.ts", "validate.mjs"));
  ({ BoundedBitmapDecoder } = await loadTsModule("lib/archive/lru-decoder.ts", "lru.mjs"));
  ({ PlaybackMetricsRecorder } = await loadTsModule("lib/archive/playback-metrics.ts", "metrics.mjs"));
  ({
    ProgressiveArchiveLoader,
    ARCHIVE_STILLS,
    ARCHIVE_MANIFEST_URL,
  } = await loadTsModule("lib/archive/manifest.ts", "manifest.mjs"));
  ({
    classifyZipPath,
    isSecretBearingPath,
    prioritizeZipFiles,
    extractZipEntriesBounded,
  } = await loadTsModule("lib/archive/zip-filter.ts", "zip-filter.mjs"));
  ({
    LIVE_DEMO_TRACES,
    LIVE_DEMO_META,
  } = await loadTsModule("lib/archive/live-demo-traces.ts", "live-demo-traces.mjs"));
});

after(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("validateGithubRepoUrl", () => {
  it("accepts standard, www, bare, trailing slash, and .git URLs", () => {
    assert.deepEqual(validateGithubRepoUrl("https://github.com/Sidhant0707/codeautopsy"), {
      ok: true,
      owner: "Sidhant0707",
      repo: "codeautopsy",
      normalizedUrl: "https://github.com/Sidhant0707/codeautopsy",
    });
    assert.equal(
      validateGithubRepoUrl("https://www.github.com/vercel/next.js/").normalizedUrl,
      "https://github.com/vercel/next.js",
    );
    assert.equal(
      validateGithubRepoUrl("github.com/facebook/react.git").normalizedUrl,
      "https://github.com/facebook/react",
    );
  });

  it("rejects empty, non-github, missing owner/repo, and invalid path segments", () => {
    assert.equal(validateGithubRepoUrl("   ").ok, false);
    assert.equal(validateGithubRepoUrl("not a url").ok, false);
    assert.equal(validateGithubRepoUrl("https://gitlab.com/foo/bar").ok, false);
    assert.equal(validateGithubRepoUrl("https://github.com/").error, "Add the owner and repository name after github.com/.");
    assert.equal(validateGithubRepoUrl("https://github.com/onlyowner").error, "Add the repository name after the owner.");
    assert.equal(validateGithubRepoUrl("https://github.com/../secret").ok, false);
    assert.equal(validateGithubRepoUrl("ftp://github.com/a/b").ok, false);
  });
});

describe("BoundedBitmapDecoder & PlaybackMetricsRecorder", () => {
  it("enforces LRU capacity, closes evicted bitmaps, and preserves MRU items", async () => {
    const closed = [];
    const decoder = new BoundedBitmapDecoder({
      cap: 3,
      decode: async () => {
        const id = closed.length + Math.random();
        return { id, close: () => closed.push(id) };
      },
    });

    decoder.setBlob("f1", new Blob(["1"]));
    decoder.setBlob("f2", new Blob(["2"]));
    decoder.setBlob("f3", new Blob(["3"]));
    decoder.setBlob("f4", new Blob(["4"]));

    const b1 = await decoder.requestDecode("f1");
    await decoder.requestDecode("f2");
    await decoder.requestDecode("f3");
    assert.equal(decoder.size, 3);

    // Refresh f1 as MRU so f2 should be evicted when f4 arrives
    assert.equal(decoder.get("f1"), b1);
    await decoder.requestDecode("f4");

    assert.equal(decoder.size, 3);
    assert.equal(decoder.peakCount, 3);
    assert.equal(closed.length, 1);
    assert.notEqual(decoder.get("f1"), null);
    assert.equal(decoder.get("f2"), null);

    // Flush releases decoded bitmaps but keeps compressed blobs
    decoder.flushDecodedBitmaps();
    assert.equal(decoder.size, 0);
    assert.equal(closed.length, 4);
    assert.equal(decoder.hasBlob("f4"), true);

    // releaseAll drops blobs too
    decoder.releaseAll();
    assert.equal(decoder.totalBlobBytes, 0);
    assert.equal(decoder.hasBlob("f4"), false);
  });

  it("isolates decode failures without throwing and records accurate playback metrics", async () => {
    const metrics = new PlaybackMetricsRecorder();
    const decoder = new BoundedBitmapDecoder({
      cap: 4,
      metrics,
      decode: async (blob) => {
        const text = await blob.text();
        if (text === "bad") throw new Error("corrupt webp");
        return { close: () => {} };
      },
    });

    decoder.setBlob("good", new Blob(["ok"]));
    decoder.setBlob("bad", new Blob(["bad"]));

    assert.notEqual(await decoder.requestDecode("good"), null);
    assert.equal(await decoder.requestDecode("bad"), null);
    assert.equal(decoder.failedCount, 1);

    metrics.startSegment();
    metrics.recordTick(0, 1, "rendered", 6.5);
    metrics.recordTick(0, 1, "rendered", 6.9); // high-refresh-rate redraw of same frameIndex (NOT a miss!)
    metrics.recordTick(1, 1, "held", 16.2);     // wanted frame 1, bitmap unavailable => bitmapMissRepeat
    metrics.recordTick(4, 1, "rendered", 35.0); // skipped indices 2 and 3 => 2 skippedSourceFrames
    metrics.recordTick(5, 1, "dropped", 22.0);  // dropped => +1 skippedSourceFrames
    metrics.recordStationaryHoldDraw();

    const summary = metrics.summary();
    assert.equal(summary.decodeFailures, 1);
    assert.equal(summary.rafCallbacks, 5);
    assert.equal(summary.uniqueSourceFramesDisplayed, 2);
    assert.equal(summary.refreshRateRedraws, 1);
    assert.equal(summary.bitmapMissRepeats, 1);
    assert.equal(summary.skippedSourceFrames, 3);
    assert.equal(summary.stationaryHoldDraws, 1);
    assert.equal(summary.rafDeltaMs.over20ms, 2);
    assert.equal(summary.rafDeltaMs.over33ms, 1);
    assert.equal(summary.decodeLatencyMs.samples, 1);
  });

  it("closes late bitmap returned after flushDecodedBitmaps without caching it", async () => {
    let resolveDecode;
    let closedCount = 0;
    const decoder = new BoundedBitmapDecoder({
      cap: 4,
      decode: () => new Promise((res) => { resolveDecode = res; }),
    });
    decoder.setBlob("slow", new Blob(["x"]));
    const p = decoder.requestDecode("slow");
    await Promise.resolve(); // let decodeFn start so we test a genuine in-flight late bitmap
    decoder.flushDecodedBitmaps();
    resolveDecode({ close: () => { closedCount += 1; } });
    const out = await p;
    assert.equal(out, null);
    assert.equal(closedCount, 1);
    assert.equal(decoder.size, 0);
  });
});

describe("ProgressiveArchiveLoader", () => {
  function fakeManifest() {
    const mk = (id, phase, i) => ({
      id,
      file: `/archive/v1/b1/${id}.webp`,
      bytes: 100,
      phase,
      u: i / 2,
      ms: i * 16,
      w1: 1,
      w2: 0,
      w_usage: 1,
      sockets: { route: [0.1, 0.5], usage: [0.8, 0.5], constants: [0.9, 0.5] },
    });
    return {
      candidate: "B1",
      label: "test",
      resolution: [960, 600],
      format: "webp",
      quality: 88,
      entry_ms: 450,
      turn_ms: 650,
      total_frames: 4,
      total_bytes: 400,
      frames: [
        mk("entry_00", "entry", 0),
        mk("entry_01", "entry", 1),
        mk("turn_00", "turn", 0),
        mk("turn_01", "turn", 1),
      ],
    };
  }

  it("skips all network fetches when reducedMotion is true", async () => {
    let calls = 0;
    const loader = new ProgressiveArchiveLoader({
      reducedMotion: true,
      fetchImpl: async () => {
        calls += 1;
        throw new Error("should not fetch");
      },
    });
    const res = await loader.loadEntry();
    assert.equal(calls, 0);
    assert.equal(res.stage, "static_ready");
    assert.equal(res.canPlayEntry, false);
    assert.equal(res.canPlayTurn, false);
  });

  it("loads entry frames first without blocking on turn frames, then loads turn", async () => {
    const stages = [];
    const seen = [];
    const manifest = fakeManifest();
    const loader = new ProgressiveArchiveLoader({
      concurrency: 2,
      onStageChange: (s) => stages.push(s),
      fetchImpl: async (url) => {
        seen.push(String(url));
        if (String(url).endsWith("b1_manifest.json")) {
          return new Response(JSON.stringify(manifest), { status: 200 });
        }
        return new Response(new Blob(["img"]), { status: 200 });
      },
    });

    const entryRes = await loader.loadEntry();
    assert.equal(entryRes.stage, "entry_ready");
    assert.equal(entryRes.canPlayEntry, true);
    assert.equal(entryRes.canPlayTurn, false);
    assert.equal(stages[0], "static_ready");
    assert.equal(seen.some((u) => u.includes("turn_")), false);

    const turnRes = await loader.preloadTurn();
    assert.equal(turnRes.stage, "turn_ready");
    assert.equal(turnRes.canPlayTurn, true);
    assert.equal(seen.some((u) => u.includes("turn_00")), true);
    loader.cancel();
  });

  it("prevents entry replay once user has interacted", async () => {
    const manifest = fakeManifest();
    const loader = new ProgressiveArchiveLoader({
      fetchImpl: async (url) => {
        if (String(url).endsWith("b1_manifest.json")) {
          return new Response(JSON.stringify(manifest), { status: 200 });
        }
        // Simulate user interacting while entry frame is still in flight
        loader.markUserInteracted();
        return new Response(new Blob(["img"]), { status: 200 });
      },
    });
    const res = await loader.loadEntry();
    assert.equal(res.stage, "entry_ready");
    assert.equal(res.canPlayEntry, false);
    assert.equal(loader.shouldAutoPlayEntry(), false);
    loader.cancel();
  });

  it("degrades cleanly to fallback on HTTP errors or stalled timeout", async () => {
    const loader404 = new ProgressiveArchiveLoader({
      fetchImpl: async () => new Response("nope", { status: 404 }),
    });
    const r404 = await loader404.loadEntry();
    assert.equal(r404.stage, "fallback");
    assert.equal(r404.canPlayEntry, false);
    assert.match(r404.fallbackReason ?? "", /404/);

    const loaderTimeout = new ProgressiveArchiveLoader({
      requestTimeoutMs: 250,
      fetchImpl: (_url, init) =>
        new Promise((_res, rej) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            rej(err);
          });
        }),
    });
    const rTo = await loaderTimeout.loadEntry();
    assert.equal(rTo.stage, "fallback");
    assert.equal(rTo.canPlayEntry, false);
  });

  it("aborts in-flight requests cleanly on cancel()", async () => {
    let aborted = false;
    const loader = new ProgressiveArchiveLoader({
      requestTimeoutMs: 5000,
      fetchImpl: (_url, init) =>
        new Promise((_res, rej) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            const err = new Error("aborted");
            err.name = "AbortError";
            rej(err);
          });
        }),
    });
    const pending = loader.loadEntry();
    await new Promise((r) => setTimeout(r, 20));
    loader.cancel();
    const res = await pending;
    assert.equal(aborted, true);
    assert.equal(res.stage, "cancelled");
  });

  it("times out stalled response bodies during json() and blob() consumption", async () => {
    const stalledJsonLoader = new ProgressiveArchiveLoader({
      requestTimeoutMs: 120,
      entryBudgetMs: 250,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: () => new Promise(() => {}), // never resolves
        blob: () => new Promise(() => {}),
      }),
    });
    const rJson = await stalledJsonLoader.loadEntry();
    assert.equal(rJson.stage, "fallback");
    assert.match(rJson.fallbackReason ?? "", /timed out|budget/i);

    const manifest = fakeManifest();
    const stalledBlobLoader = new ProgressiveArchiveLoader({
      requestTimeoutMs: 120,
      entryBudgetMs: 250,
      fetchImpl: async (url) => {
        if (String(url).endsWith("b1_manifest.json")) {
          return new Response(JSON.stringify(manifest), { status: 200 });
        }
        return {
          ok: true,
          status: 200,
          blob: () => new Promise(() => {}), // stalled body
          json: () => new Promise(() => {}),
        };
      },
    });
    const rBlob = await stalledBlobLoader.loadEntry();
    assert.equal(rBlob.stage, "fallback");
    assert.match(rBlob.fallbackReason ?? "", /timed out|budget/i);
  });

  it("enforces total entryBudgetMs deadline across multi-frame fetches", async () => {
    const manifest = fakeManifest();
    const loader = new ProgressiveArchiveLoader({
      concurrency: 1,
      requestTimeoutMs: 2000,
      entryBudgetMs: 160,
      fetchImpl: async (url) => {
        if (String(url).endsWith("b1_manifest.json")) {
          return new Response(JSON.stringify(manifest), { status: 200 });
        }
        await new Promise((r) => setTimeout(r, 110));
        return new Response(new Blob(["img"]), { status: 200 });
      },
    });
    const res = await loader.loadEntry();
    assert.equal(res.stage, "fallback");
    assert.match(res.fallbackReason ?? "", /budget/i);
  });

  it("prevents stale cancelled session from corrupting a rapidly reopened session", async () => {
    const manifest = fakeManifest();
    let callNum = 0;
    let resolveFirstManifest;
    const loader = new ProgressiveArchiveLoader({
      requestTimeoutMs: 3000,
      fetchImpl: (url) => {
        callNum += 1;
        if (String(url).endsWith("b1_manifest.json") && callNum === 1) {
          return new Promise((res) => { resolveFirstManifest = res; });
        }
        if (String(url).endsWith("b1_manifest.json")) {
          return Promise.resolve(new Response(JSON.stringify(manifest), { status: 200 }));
        }
        return Promise.resolve(new Response(new Blob(["ok"]), { status: 200 }));
      },
    });

    const first = loader.loadEntry();
    await new Promise((r) => setTimeout(r, 10));
    loader.cancel();
    const second = loader.loadEntry();
    const r2 = await second;
    assert.equal(r2.stage, "entry_ready");

    // Late resolution from the cancelled first session must not alter the second session.
    resolveFirstManifest(new Response("bad json {{{", { status: 200 }));
    const r1 = await first;
    assert.equal(r1.stage, "cancelled");
    assert.equal(loader.currentStage, "entry_ready");
    assert.equal(loader.loadedManifest?.total_frames, 4);
    loader.cancel();
  });
});

describe("zip-filter secret exclusion & prioritization", () => {
  it("excludes .env variants, private keys, certs, and credential files", () => {
    const secrets = [
      ".env",
      ".env.local",
      "apps/web/.env.production",
      ".ssh/id_rsa",
      "keys/id_ed25519",
      "certs/server.pem",
      "deploy/private.key",
      "config/service-account-prod.json",
      "config/credentials.json",
      "credentials.ini",
      "credentials.toml",
      "credentials.prod.json",
      "secrets.env",
      "secrets.local.json",
      "app_credentials.yaml",
      "api-token.json",
      "prod.env",
      ".npmrc",
      ".aws/credentials",
      "secrets.yaml",
      "auth/token.json",
      ".kube/config",
    ];
    for (const p of secrets) {
      assert.equal(isSecretBearingPath(p), true, `Expected secret path blocked: ${p}`);
      assert.equal(classifyZipPath(p), "secret", `Expected reason 'secret' for ${p}`);
    }
    assert.equal(classifyZipPath("node_modules/react/index.js"), "blocked_dir");
    assert.equal(classifyZipPath("public/logo.png"), "blocked_ext");
    assert.equal(classifyZipPath("src/index.ts"), "ok");
    assert.equal(classifyZipPath("app/api/chat/route.ts"), "ok");
  });

  it("never opens excluded entries and stops reading an oversized file at its first over-limit chunk", async () => {
    const opened = [];
    let pauses = 0;
    let active = 0;
    let peak = 0;
    const entry = (name, text, delay = 1) => ({
      name,
      internalStream(format) {
        assert.equal(format, "uint8array");
        opened.push(name);
        const events = {};
        let paused = false;
        return {
          on(event, callback) { events[event] = callback; return this; },
          pause() { pauses++; paused = true; },
          resume() {
            peak = Math.max(peak, ++active);
            setTimeout(() => {
              active--;
              events.data(new TextEncoder().encode(text));
              if (!paused) events.end();
              else events.data(Uint8Array.of(1)); // Late callback from current worker.
            }, delay);
          },
        };
      },
    });
    const result = await extractZipEntriesBounded([
      entry(".env.local", "excluded"),
      entry("keys/credentials.ini", "excluded"),
      entry("secrets.local.json", "excluded"),
      entry("node_modules/lib/x.js", "ignored"),
      entry("src/nested.ts", "nested"),
      entry("big.ts", "x".repeat(80)),
      entry("first.ts", "first", 12),
      entry("second.ts", "second"),
    ], { maxFiles: 2, concurrency: 2, maxSingleFileBytes: 16, maxTotalBytes: 64 });
    assert.equal(result.secretSkipped, 3);
    assert.equal(result.oversizedSkipped, 1);
    assert.equal(peak, 2);
    assert.equal(pauses, 1);
    assert.deepEqual(opened, ["big.ts", "first.ts", "second.ts"]);
    assert.deepEqual(result.files.map((file) => file.path), ["first.ts", "second.ts"]);
  });

  it("streams real DEFLATE and STORE entries with no whole-entry reads", async () => {
    const zip = new JSZip();
    const text = "a".repeat(16383) + "🌱 टीम";
    const bytes = Buffer.byteLength(text);
    zip.file("big.ts", "x".repeat(600000), { compression: "DEFLATE" });
    // Encode as bytes so the ZIP writer cannot split a UTF-16 surrogate pair.
    zip.file("exact.ts", new TextEncoder().encode(text), { compression: "DEFLATE" });
    zip.file("stored.ts", "const value = 3", { compression: "STORE" });
    zip.file("config/.env.local", "excluded");
    const archive = await JSZip.loadAsync(await zip.generateAsync({ type: "uint8array" }));
    const entries = Object.values(archive.files);
    for (const item of entries) {
      item.async = () => assert.fail("Whole-entry materialization");
    }
    const result = await extractZipEntriesBounded(entries, { maxSingleFileBytes: bytes });
    assert.equal(result.secretSkipped, 1);
    assert.equal(result.oversizedSkipped, 1);
    assert.equal(result.extractedBytes, bytes + 15);
    assert.deepEqual(result.files, [
      { path: "exact.ts", content: text },
      { path: "stored.ts", content: "const value = 3" },
    ]);
  });

  it("enforces the aggregate limit during reads and skips later entries", async () => {
    const zip = new JSZip();
    zip.file("a.ts", "abc");
    zip.file("b.ts", "€€");
    zip.file("never.ts", "a");
    const files = Object.values(zip.files);
    files[2].internalStream = () => assert.fail("Budget was already spent");
    const result = await extractZipEntriesBounded(files, {
      maxSingleFileBytes: 6, maxTotalBytes: 8, concurrency: 4,
    });
    assert.equal(result.stoppedAtBudget, true);
    assert.equal(result.oversizedSkipped, 1);
    assert.equal(result.extractedBytes, 3);
    assert.deepEqual(result.files, [{ path: "a.ts", content: "abc" }]);
  });

  it("retains archive order at the 40-file boundary and recovers from malformed text", async () => {
    const zip = new JSZip();
    zip.file("invalid.bin", Uint8Array.of(255));
    zip.file("empty.ts", "  ");
    zip.file("nested/last.ts", "nested");
    for (let i = 0; i < 43; i++) zip.file(`file-${i}.ts`, `let x = ${i}`);
    const result = await extractZipEntriesBounded(Object.values(zip.files));
    assert.deepEqual(result.files.map((f) => f.path), Array.from({ length: 40 }, (_, i) => `file-${i}.ts`));
  });

  it("never falls back to unbounded reads if streaming is unavailable", async () => {
    await assert.rejects(
      extractZipEntriesBounded([{ name: "index.ts", async: () => assert.fail("Unexpected read") }]),
      /cannot safely stream/,
    );
  });

  it("matches verified live-demo trace IDs and files in public/live-demo/recording.json", () => {
    const rec = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, LIVE_DEMO_META.sourceFile), "utf-8"),
    );
    const traceIds = new Set(rec.browser.map((e) => e.tr).filter(Boolean));
    assert.equal(traceIds.has(LIVE_DEMO_TRACES.empty.recordingTraceId), true);
    assert.equal(traceIds.has(LIVE_DEMO_TRACES.valid.recordingTraceId), true);
    for (const tr of Object.values(LIVE_DEMO_TRACES)) {
      for (const st of tr.stages) {
        if (st.file) {
          assert.equal(Boolean(rec.sources[st.file]), true, `Missing source ${st.file} in recording.json`);
        }
      }
    }
  });

  it("prioritizes shallowest allowed source files and caps at 40", () => {
    const input = [
      { path: ".env.local" },
      { path: "a/b/c/deep.ts" },
      { path: "index.ts" },
      { path: "node_modules/pkg/a.js" },
      { path: "src/app.ts" },
      ...Array.from({ length: 50 }, (_, i) => ({ path: `src/f${i}.ts` })),
    ];
    const out = prioritizeZipFiles(input);
    assert.equal(out.length, 40);
    assert.equal(out[0].path, "index.ts");
    assert.equal(out.some((f) => f.path.includes(".env") || f.path.includes("node_modules")), false);
  });
});

describe("public/archive/v1 asset manifest integrity", () => {
  it("contains all referenced static stills, manifest, and 69 B1 WebP frames on disk", () => {
    for (const [key, urlPath] of Object.entries(ARCHIVE_STILLS)) {
      const diskPath = path.join(REPO_ROOT, "public", urlPath);
      assert.equal(fs.existsSync(diskPath), true, `Missing still ${key}: ${diskPath}`);
      assert.ok(fs.statSync(diskPath).size > 0, `Empty still ${key}`);
    }

    const manifestDisk = path.join(REPO_ROOT, "public", ARCHIVE_MANIFEST_URL);
    assert.equal(fs.existsSync(manifestDisk), true, `Missing manifest: ${manifestDisk}`);
    const manifest = JSON.parse(fs.readFileSync(manifestDisk, "utf-8"));
    assert.equal(manifest.candidate, "B1");
    assert.equal(manifest.entry_ms, 450);
    assert.equal(manifest.turn_ms, 650);
    assert.equal(manifest.frames.length, 69);

    for (const fr of manifest.frames) {
      const framePath = path.join(REPO_ROOT, "public", fr.file);
      assert.equal(fs.existsSync(framePath), true, `Missing B1 frame: ${framePath}`);
      assert.equal(fs.statSync(framePath).size, fr.bytes, `Byte mismatch for ${fr.id}`);
    }
  });
});
