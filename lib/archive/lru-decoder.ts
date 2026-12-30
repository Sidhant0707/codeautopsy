/**
 * Bounded LRU bitmap decoder for Archive B1 WebP frames.
 *
 * Keeps decoded bitmap memory tightly capped (default LRU_CAP = 12 frames ≈
 * 26.4 MiB RGBA at 960×600 vs ~151.6 MiB if all 69 frames stay decoded).
 * Every failed decode is isolated, recorded via PlaybackMetricsRecorder, and
 * resolves to null so playback degrades gracefully without crashing or stalling.
 */

import { PlaybackMetricsRecorder } from "./playback-metrics";

export const DEFAULT_LRU_CAP = 12;
export const DEFAULT_LOOKAHEAD = 6;
export const FRAME_WIDTH = 960;
export const FRAME_HEIGHT = 600;
export const BYTES_PER_BITMAP_EST = FRAME_WIDTH * FRAME_HEIGHT * 4;

export interface ClosableBitmap {
  close?: () => void;
}

export type DecodeBitmapFn<T extends ClosableBitmap = ImageBitmap> = (
  blob: Blob,
) => Promise<T>;

export interface BoundedBitmapDecoderOptions<T extends ClosableBitmap> {
  cap?: number;
  decode?: DecodeBitmapFn<T>;
  metrics?: PlaybackMetricsRecorder;
  now?: () => number;
}

function defaultDecode(blob: Blob): Promise<ImageBitmap> {
  return createImageBitmap(blob);
}

function defaultNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export class BoundedBitmapDecoder<T extends ClosableBitmap = ImageBitmap> {
  private readonly cap: number;
  private readonly decodeFn: DecodeBitmapFn<T>;
  private readonly nowFn: () => number;
  readonly metrics: PlaybackMetricsRecorder;

  private blobs = new Map<string, Blob>();
  private lru = new Map<string, T>();
  private inflight = new Map<string, Promise<T | null>>();
  private failedIds = new Set<string>();
  private generation = 0;
  private blobBytes = 0;
  private peakDecoded = 0;

  constructor(options: BoundedBitmapDecoderOptions<T> = {}) {
    this.cap = Math.max(1, options.cap ?? DEFAULT_LRU_CAP);
    this.decodeFn = (options.decode ?? defaultDecode) as DecodeBitmapFn<T>;
    this.metrics = options.metrics ?? new PlaybackMetricsRecorder();
    this.nowFn = options.now ?? defaultNow;
  }

  get size(): number {
    return this.lru.size;
  }

  get capacity(): number {
    return this.cap;
  }

  get peakCount(): number {
    return this.peakDecoded;
  }

  get totalBlobBytes(): number {
    return this.blobBytes;
  }

  get estimatedDecodedBytes(): number {
    return this.lru.size * BYTES_PER_BITMAP_EST;
  }

  get failedCount(): number {
    return this.failedIds.size;
  }

  hasBlob(id: string): boolean {
    return this.blobs.has(id);
  }

  setBlob(id: string, blob: Blob): void {
    const prev = this.blobs.get(id);
    if (prev) this.blobBytes -= prev.size;
    this.blobs.set(id, blob);
    this.blobBytes += blob.size;
    this.failedIds.delete(id);
  }

  /** Retrieve bitmap and refresh MRU position, or null if not yet decoded. */
  get(id: string): T | null {
    const hit = this.lru.get(id);
    if (!hit) return null;
    this.lru.delete(id);
    this.lru.set(id, hit);
    return hit;
  }

  private put(id: string, bmp: T): void {
    if (this.lru.has(id)) {
      this.lru.delete(id);
    } else if (this.lru.size >= this.cap) {
      const oldestKey = this.lru.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = this.lru.get(oldestKey);
        this.lru.delete(oldestKey);
        this.safeClose(oldest);
      }
    }
    this.lru.set(id, bmp);
    if (this.lru.size > this.peakDecoded) {
      this.peakDecoded = this.lru.size;
    }
  }

  private safeClose(bmp: T | undefined): void {
    if (!bmp || typeof bmp.close !== "function") return;
    try {
      bmp.close();
    } catch {
      // Closing an already-detached bitmap is a safe no-op.
    }
  }

  /**
   * Queue async decode for `id`. Never rejects: returns null on missing blob,
   * cancellation (flush/release), or decode failure.
   */
  requestDecode(id: string): Promise<T | null> {
    const existing = this.get(id);
    if (existing) return Promise.resolve(existing);

    const active = this.inflight.get(id);
    if (active) return active;

    if (this.failedIds.has(id)) return Promise.resolve(null);

    const blob = this.blobs.get(id);
    if (!blob) return Promise.resolve(null);

    const gen = this.generation;
    const t0 = this.nowFn();

    const task = Promise.resolve()
      .then(() => {
        if (this.generation !== gen) return null;
        return this.decodeFn(blob);
      })
      .then((bmp) => {
        if (!bmp) return null;
        if (this.generation !== gen) {
          this.safeClose(bmp);
          return null;
        }
        const elapsed = this.nowFn() - t0;
        this.metrics.recordDecodeSuccess(elapsed);
        this.put(id, bmp);
        return bmp;
      })
      .catch(() => {
        if (this.generation === gen) {
          this.failedIds.add(id);
          this.metrics.recordDecodeFailure();
        }
        return null;
      })
      .finally(() => {
        if (this.inflight.get(id) === task) {
          this.inflight.delete(id);
        }
      });

    this.inflight.set(id, task);
    return task;
  }

  /**
   * Release all decoded GPU/CPU bitmaps (e.g., when settling on a stationary A still)
   * while retaining compressed WebP blobs for instant subsequent transitions.
   */
  flushDecodedBitmaps(): void {
    this.generation += 1;
    this.inflight.clear();
    this.lru.forEach((bmp) => this.safeClose(bmp));
    this.lru.clear();
  }

  /** Release everything (bitmaps, blobs, failures) when the Example modal closes. */
  releaseAll(): void {
    this.flushDecodedBitmaps();
    this.blobs.clear();
    this.failedIds.clear();
    this.blobBytes = 0;
  }
}
