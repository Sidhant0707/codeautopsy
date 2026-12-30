/**
 * Versioned Archive asset paths, manifest types, and progressive loader.
 *
 * Design guarantees addressing Phase 3 + M2 independent reviews:
 *   1. Stage 0 (immediate): static A stills are always ready for instant display
 *      — never blocks opening the Example on all 69 frames.
 *   2. Stage 1 (entry stream): loads manifest + entry frames with AbortController,
 *      per-request timeout spanning headers AND body consumption (json/blob),
 *      total entry loading budget timer, and bounded concurrency.
 *   3. Stage 2 (background turn stream): loads turn frames quietly after Step 1
 *      is open; cancellation immediately aborts all pending requests.
 *   4. Session token isolation: a stale cancelled operation (including late
 *      json()/blob() resolutions) can NEVER mutate a newly opened session.
 *   5. Interaction latch: `markUserInteracted()` ensures late-arriving entry
 *      frames never replay the entry animation after the visitor has interacted.
 *   6. Graceful degradation: any HTTP error, timeout, missing frame, or corrupt
 *      manifest falls back cleanly to stationary high-resolution A stills.
 */

import { BoundedBitmapDecoder, type ClosableBitmap } from "./lru-decoder";

export const ARCHIVE_ASSET_VERSION = "v1";

export const ARCHIVE_STILLS = {
  heroDesktop: `/archive/${ARCHIVE_ASSET_VERSION}/images/hero-desktop.webp`,
  heroLaptop: `/archive/${ARCHIVE_ASSET_VERSION}/images/hero-laptop.webp`,
  heroMobile: `/archive/${ARCHIVE_ASSET_VERSION}/images/hero-mobile.webp`,
  step1: `/archive/${ARCHIVE_ASSET_VERSION}/images/step1-route-usage.webp`,
  step2: `/archive/${ARCHIVE_ASSET_VERSION}/images/step2-usage-constants.webp`,
  logoMark: `/archive/${ARCHIVE_ASSET_VERSION}/images/codeautopsy-logo-mark.webp`,
} as const;

export const ARCHIVE_MANIFEST_URL = `/archive/${ARCHIVE_ASSET_VERSION}/b1/b1_manifest.json`;

/** Verified Pass 6.2 normalized socket coordinates (unchanged from Phase 3). */
export const ARCHIVE_SOCKET_UV = {
  heroDesktop: { w: 1440, h: 900, route: [0.18457, 0.82718] as const, usage: [0.81244, 0.81436] as const },
  heroLaptop: { w: 1366, h: 720, route: [0.18457, 0.82156] as const, usage: [0.81244, 0.80636] as const },
  heroMobile: { w: 780, h: 1688, route: [0.2266, 0.84855] as const, usage: [0.77109, 0.84531] as const },
  step1: {
    w: 1440,
    h: 900,
    route: [0.08832, 0.60012] as const,
    usage: [0.80201, 0.57828] as const,
    constants: [0.92397, 0.5553] as const,
  },
  step2: {
    w: 1440,
    h: 900,
    route: [-1.17, 0.66] as const,
    usage: [0.27873, 0.59593] as const,
    constants: [0.61256, 0.5597] as const,
  },
} as const;

export const ARCHIVE_TIMING = {
  entryMs: 450,
  turnMs: 650,
} as const;

export type ArchiveFramePhase = "hold_hero" | "entry" | "hold_step1" | "turn" | "hold_step2";

export interface ArchiveSocketCoords {
  route: [number, number];
  usage: [number, number];
  constants: [number, number];
}

export interface ArchiveFrameRecord {
  id: string;
  file: string;
  bytes: number;
  phase: ArchiveFramePhase;
  u: number;
  ms: number;
  w1: number;
  w2: number;
  w_usage: number;
  sockets: ArchiveSocketCoords;
}

export interface ArchiveManifest {
  candidate: "B1";
  version?: string;
  base_path?: string;
  label: string;
  resolution: [number, number];
  format: "webp";
  quality: number;
  entry_ms: number;
  turn_ms: number;
  total_frames: number;
  total_bytes: number;
  frames: ArchiveFrameRecord[];
  stills?: Record<string, string>;
}

export type ProgressiveStage =
  | "idle"
  | "static_ready"
  | "entry_ready"
  | "turn_ready"
  | "fallback"
  | "cancelled";

export interface ProgressiveLoaderOptions<T extends ClosableBitmap = ImageBitmap> {
  manifestUrl?: string;
  fetchImpl?: typeof fetch;
  decoder?: BoundedBitmapDecoder<T>;
  concurrency?: number;
  requestTimeoutMs?: number;
  entryBudgetMs?: number;
  reducedMotion?: boolean;
  onStageChange?: (stage: ProgressiveStage, detail?: string) => void;
}

export interface ProgressiveLoadResult {
  stage: ProgressiveStage;
  canPlayEntry: boolean;
  canPlayTurn: boolean;
  fallbackReason?: string;
}

function makeAbortError(message: string): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function raceWithSignal<R>(promise: Promise<R>, signal: AbortSignal, reason: string): Promise<R> {
  if (signal.aborted) {
    return Promise.reject(makeAbortError(reason));
  }
  return new Promise<R>((resolve, reject) => {
    const onAbort = () => reject(makeAbortError(reason));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function isValidManifest(value: unknown): value is ArchiveManifest {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    v.candidate === "B1" &&
    Array.isArray(v.frames) &&
    v.frames.length > 0 &&
    typeof v.entry_ms === "number" &&
    typeof v.turn_ms === "number"
  );
}

/**
 * Progressive loader controlling manifest fetch, entry frame streaming,
 * background turn preloading, body-aware timeouts, total entry budget,
 * session isolation, and user-interaction latching.
 */
export class ProgressiveArchiveLoader<T extends ClosableBitmap = ImageBitmap> {
  private readonly manifestUrl: string;
  private readonly fetchImpl: typeof fetch;
  readonly decoder: BoundedBitmapDecoder<T>;
  private readonly concurrency: number;
  private readonly requestTimeoutMs: number;
  private readonly entryBudgetMs: number;
  private readonly onStageChange?: (stage: ProgressiveStage, detail?: string) => void;
  private reducedMotion: boolean;

  private controller: AbortController | null = null;
  private sessionId = 0;
  private manifest: ArchiveManifest | null = null;
  private entryFrames: ArchiveFrameRecord[] = [];
  private turnFrames: ArchiveFrameRecord[] = [];
  private entryReady = false;
  private turnReady = false;
  private stage: ProgressiveStage = "idle";
  private userInteracted = false;
  private fallbackReason: string | undefined;

  constructor(options: ProgressiveLoaderOptions<T> = {}) {
    this.manifestUrl = options.manifestUrl ?? ARCHIVE_MANIFEST_URL;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.decoder = options.decoder ?? new BoundedBitmapDecoder<T>();
    this.concurrency = Math.max(1, options.concurrency ?? 6);
    this.requestTimeoutMs = Math.max(100, options.requestTimeoutMs ?? 4000);
    this.entryBudgetMs = Math.max(150, options.entryBudgetMs ?? 6000);
    this.reducedMotion = Boolean(options.reducedMotion);
    this.onStageChange = options.onStageChange;
  }

  get currentStage(): ProgressiveStage {
    return this.stage;
  }

  get loadedManifest(): ArchiveManifest | null {
    return this.manifest;
  }

  get entrySequence(): readonly ArchiveFrameRecord[] {
    return this.entryFrames;
  }

  get turnSequence(): readonly ArchiveFrameRecord[] {
    return this.turnFrames;
  }

  get hasInteracted(): boolean {
    return this.userInteracted;
  }

  setReducedMotion(value: boolean): void {
    this.reducedMotion = value;
  }

  /**
   * Call as soon as the visitor clicks Next, Previous, Back, or Close.
   * Ensures late-arriving entry frames can never replay or flash Step 1 entry.
   */
  markUserInteracted(): void {
    this.userInteracted = true;
  }

  /** True only when entry frames are loaded AND the visitor has not yet interacted. */
  shouldAutoPlayEntry(): boolean {
    return this.entryReady && !this.reducedMotion && !this.userInteracted && this.stage !== "fallback";
  }

  get canPlayTurn(): boolean {
    return this.turnReady && !this.reducedMotion && this.stage !== "fallback";
  }

  private setStage(next: ProgressiveStage, detail?: string): void {
    this.stage = next;
    this.onStageChange?.(next, detail);
  }

  private isSessionActive(sid: number, signal: AbortSignal): boolean {
    return this.sessionId === sid && !signal.aborted;
  }

  /**
   * Runs `fetch()` AND full response body consumption (`consume`) under a single
   * timeout + parent cancellation signal. Guarantees stalled `.json()` or `.blob()`
   * bodies abort cleanly instead of hanging forever.
   */
  private async fetchAndConsume<R>(
    url: string,
    parentSignal: AbortSignal,
    consume: (res: Response) => Promise<R>,
    budgetDeadlineMs?: number,
  ): Promise<R> {
    const reqCtrl = new AbortController();
    let timedOut = false;
    let budgetExceeded = false;

    const onParentAbort = () => reqCtrl.abort();
    parentSignal.addEventListener("abort", onParentAbort, { once: true });

    const remainingBudget =
      budgetDeadlineMs !== undefined ? budgetDeadlineMs - Date.now() : Infinity;
    if (remainingBudget <= 0) {
      parentSignal.removeEventListener("abort", onParentAbort);
      throw makeAbortError("Entry animation loading budget exceeded.");
    }

    const effectiveTimeoutMs = Math.max(1, Math.min(this.requestTimeoutMs, remainingBudget));
    const timer = setTimeout(() => {
      if (budgetDeadlineMs !== undefined && effectiveTimeoutMs === remainingBudget) {
        budgetExceeded = true;
      } else {
        timedOut = true;
      }
      reqCtrl.abort();
    }, effectiveTimeoutMs);

    try {
      const res = await raceWithSignal(
        this.fetchImpl(url, { signal: reqCtrl.signal }),
        reqCtrl.signal,
        budgetExceeded
          ? "Entry animation loading budget exceeded."
          : `Request timed out or cancelled for ${url}.`,
      );
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return await raceWithSignal(
        consume(res),
        reqCtrl.signal,
        budgetExceeded
          ? "Entry animation loading budget exceeded."
          : `Response body timed out or cancelled for ${url}.`,
      );
    } catch (err) {
      if (budgetExceeded) {
        throw makeAbortError("Entry animation loading budget exceeded.");
      }
      if (timedOut) {
        throw makeAbortError(`Request timed out reading ${url}.`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  }

  private async fetchBatch(
    frames: ArchiveFrameRecord[],
    sid: number,
    signal: AbortSignal,
    deadlineMs?: number,
  ): Promise<{ ok: boolean; cancelled?: boolean; reason?: string }> {
    let cursor = 0;
    let failureReason: string | undefined;

    const worker = async (): Promise<void> => {
      while (cursor < frames.length) {
        if (!this.isSessionActive(sid, signal)) return;
        if (failureReason) return;
        if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
          failureReason = "Entry animation loading budget exceeded.";
          return;
        }
        const idx = cursor++;
        const frame = frames[idx];
        if (this.decoder.hasBlob(frame.id)) continue;
        try {
          const blob = await this.fetchAndConsume(
            frame.file,
            signal,
            (res) => res.blob(),
            deadlineMs,
          );
          if (!this.isSessionActive(sid, signal)) return;
          this.decoder.setBlob(frame.id, blob);
        } catch (err) {
          if (!this.isSessionActive(sid, signal)) return;
          failureReason =
            failureReason ??
            (err instanceof Error
              ? err.message
              : isAbortError(err)
                ? `Request timed out for ${frame.id}.`
                : `Failed loading ${frame.id}.`);
          return;
        }
      }
    };

    const poolSize = Math.min(this.concurrency, frames.length);
    await Promise.all(Array.from({ length: poolSize }, () => worker()));

    if (!this.isSessionActive(sid, signal)) {
      return { ok: false, cancelled: true, reason: "cancelled" };
    }
    if (failureReason) return { ok: false, reason: failureReason };
    return { ok: true };
  }

  /**
   * Stage 0 -> Stage 1: immediately marks static stills ready, then streams
   * manifest + entry frames. Never rejects.
   */
  async loadEntry(): Promise<ProgressiveLoadResult> {
    this.cancel();
    const sid = this.sessionId;
    this.userInteracted = false;
    this.fallbackReason = undefined;
    this.entryReady = false;
    this.turnReady = false;
    this.manifest = null;
    this.entryFrames = [];
    this.turnFrames = [];

    // Stage 0: static A stills are always immediately usable.
    this.setStage("static_ready");

    if (this.reducedMotion) {
      return { stage: "static_ready", canPlayEntry: false, canPlayTurn: false };
    }

    const ctrl = new AbortController();
    this.controller = ctrl;
    const deadline = Date.now() + this.entryBudgetMs;

    try {
      const raw = await this.fetchAndConsume<unknown>(
        this.manifestUrl,
        ctrl.signal,
        (res) => res.json(),
        deadline,
      );
      if (!this.isSessionActive(sid, ctrl.signal)) {
        return { stage: "cancelled", canPlayEntry: false, canPlayTurn: false };
      }
      if (!isValidManifest(raw)) {
        throw new Error("Invalid archive manifest structure.");
      }

      this.manifest = raw;
      this.entryFrames = raw.frames.filter((f) => f.phase === "entry");
      this.turnFrames = raw.frames.filter((f) => f.phase === "turn");

      if (this.entryFrames.length === 0) {
        throw new Error("Archive manifest contains no entry frames.");
      }

      const batch = await this.fetchBatch(this.entryFrames, sid, ctrl.signal, deadline);
      if (batch.cancelled || !this.isSessionActive(sid, ctrl.signal)) {
        return { stage: "cancelled", canPlayEntry: false, canPlayTurn: false };
      }
      if (!batch.ok) {
        throw new Error(batch.reason ?? "Entry frames failed to load.");
      }

      this.entryReady = true;
      this.setStage("entry_ready");
      return {
        stage: "entry_ready",
        canPlayEntry: this.shouldAutoPlayEntry(),
        canPlayTurn: false,
      };
    } catch (err) {
      // Crucial session guard: a cancelled/stale call must NEVER touch a newer session.
      if (!this.isSessionActive(sid, ctrl.signal)) {
        return { stage: "cancelled", canPlayEntry: false, canPlayTurn: false };
      }
      const msg = err instanceof Error ? err.message : "Unable to load entry animation.";
      this.fallbackReason = msg;
      this.setStage("fallback", msg);
      return {
        stage: "fallback",
        canPlayEntry: false,
        canPlayTurn: false,
        fallbackReason: msg,
      };
    }
  }

  /**
   * Stage 2: loads turn frames in the background after Step 1 is displayed.
   * Never rejects; if unavailable, the UI transitions cleanly on static Step 2.
   */
  async preloadTurn(): Promise<ProgressiveLoadResult> {
    if (this.reducedMotion || this.stage === "fallback") {
      return {
        stage: this.stage,
        canPlayEntry: false,
        canPlayTurn: false,
        fallbackReason: this.fallbackReason,
      };
    }
    if (this.turnReady) {
      return {
        stage: this.stage,
        canPlayEntry: this.shouldAutoPlayEntry(),
        canPlayTurn: true,
      };
    }
    const ctrl = this.controller;
    const sid = this.sessionId;
    if (!ctrl || !this.isSessionActive(sid, ctrl.signal) || this.turnFrames.length === 0) {
      return { stage: this.stage, canPlayEntry: false, canPlayTurn: false };
    }

    const batch = await this.fetchBatch(this.turnFrames, sid, ctrl.signal);
    if (batch.cancelled || !this.isSessionActive(sid, ctrl.signal)) {
      return { stage: "cancelled", canPlayEntry: false, canPlayTurn: false };
    }
    if (!batch.ok) {
      this.fallbackReason = batch.reason;
      this.setStage("fallback", batch.reason);
      return {
        stage: "fallback",
        canPlayEntry: false,
        canPlayTurn: false,
        fallbackReason: batch.reason,
      };
    }

    this.turnReady = true;
    this.setStage("turn_ready");
    return {
      stage: "turn_ready",
      canPlayEntry: this.shouldAutoPlayEntry(),
      canPlayTurn: true,
    };
  }

  /** Abort all in-flight fetches, bump session ID, and release decoded bitmaps + blobs. */
  cancel(): void {
    this.sessionId += 1;
    if (this.controller) {
      this.controller.abort();
      this.controller = null;
    }
    this.entryReady = false;
    this.turnReady = false;
    this.decoder.releaseAll();
    if (this.stage !== "idle") {
      this.setStage("cancelled");
    }
  }
}
