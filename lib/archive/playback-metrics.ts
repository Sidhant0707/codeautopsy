/**
 * Decode-aware playback metrics for the Archive B1 + A transition player.
 *
 * Explicitly separates:
 *   - rafCallbacks: total requestAnimationFrame callbacks fired
 *   - uniqueSourceFramesDisplayed: distinct source frames drawn fresh
 *   - refreshRateRedraws: normal ticks repeating the ALREADY-displayed current
 *     source index (e.g., 144 Hz display playing a 60 fps B1 sequence — NOT a failure!)
 *   - bitmapMissRepeats: ticks where playhead moved to a NEW index whose bitmap
 *     was unavailable, forcing a held prior frame
 *   - skippedSourceFrames: source frame indices jumped past by playhead advance
 *   - decodeFailures: createImageBitmap rejections
 *   - stationaryHoldDraws: actual canvas drawImage calls executed while settled on A stills
 */

export interface PlaybackMetricsSummary {
  rafCallbacks: number;
  uniqueSourceFramesDisplayed: number;
  refreshRateRedraws: number;
  bitmapMissRepeats: number;
  skippedSourceFrames: number;
  decodeFailures: number;
  stationaryHoldDraws: number;
  decodeLatencyMs: {
    samples: number;
    p50: number;
    p95: number;
    max: number;
  };
  rafDeltaMs: {
    samples: number;
    p50: number;
    p95: number;
    max: number;
    over20ms: number;
    over33ms: number;
  };
  bitmapMissRatio: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)));
  return Number(sorted[idx].toFixed(2));
}

export class PlaybackMetricsRecorder {
  private rafCallbacks = 0;
  private uniqueSourceFramesDisplayed = 0;
  private refreshRateRedraws = 0;
  private bitmapMissRepeats = 0;
  private skippedSourceFrames = 0;
  private decodeFailures = 0;
  private stationaryHoldDraws = 0;
  private decodeLatencies: number[] = [];
  private rafDeltas: number[] = [];
  private lastPlayheadIdx: number | null = null;
  private lastDisplayedIdx: number | null = null;

  reset(): void {
    this.rafCallbacks = 0;
    this.uniqueSourceFramesDisplayed = 0;
    this.refreshRateRedraws = 0;
    this.bitmapMissRepeats = 0;
    this.skippedSourceFrames = 0;
    this.decodeFailures = 0;
    this.stationaryHoldDraws = 0;
    this.decodeLatencies = [];
    this.rafDeltas = [];
    this.lastPlayheadIdx = null;
    this.lastDisplayedIdx = null;
  }

  /** Begin a new transition segment so playhead index jumps do not carry over. */
  startSegment(): void {
    this.lastPlayheadIdx = null;
    this.lastDisplayedIdx = null;
  }

  recordDecodeSuccess(durationMs: number): void {
    if (Number.isFinite(durationMs) && durationMs >= 0) {
      this.decodeLatencies.push(durationMs);
    }
  }

  recordDecodeFailure(): void {
    this.decodeFailures += 1;
  }

  /** Record an actual canvas drawImage execution while settled on a stationary A hold. */
  recordStationaryHoldDraw(): void {
    this.stationaryHoldDraws += 1;
  }

  /**
   * Record one requestAnimationFrame tick during active transition playback.
   * @param frameIndex Playhead index within the active sequence (0..N-1)
   * @param direction  1 for forward, -1 for reverse
   * @param outcome    "rendered" (fresh bitmap for this index available), "held" (unavailable bitmap), or "dropped" (no bitmap at all)
   * @param rafDeltaMs Optional time since previous rAF callback
   */
  recordTick(
    frameIndex: number,
    direction: 1 | -1,
    outcome: "rendered" | "held" | "dropped",
    rafDeltaMs?: number,
  ): void {
    this.rafCallbacks += 1;

    if (this.lastPlayheadIdx !== null) {
      const step = (frameIndex - this.lastPlayheadIdx) * direction;
      if (step > 1) {
        this.skippedSourceFrames += step - 1;
      }
    }

    if (outcome === "rendered") {
      if (this.lastDisplayedIdx === frameIndex) {
        this.refreshRateRedraws += 1;
      } else {
        this.uniqueSourceFramesDisplayed += 1;
        this.lastDisplayedIdx = frameIndex;
      }
    } else if (outcome === "held") {
      // Only penalize as a bitmap miss when playhead wanted a different frame
      if (this.lastDisplayedIdx === frameIndex) {
        this.refreshRateRedraws += 1;
      } else {
        this.bitmapMissRepeats += 1;
      }
    } else {
      this.skippedSourceFrames += 1;
    }

    this.lastPlayheadIdx = frameIndex;

    if (rafDeltaMs !== undefined && Number.isFinite(rafDeltaMs) && rafDeltaMs >= 0) {
      this.rafDeltas.push(rafDeltaMs);
    }
  }

  summary(): PlaybackMetricsSummary {
    const dSorted = [...this.decodeLatencies].sort((a, b) => a - b);
    const rSorted = [...this.rafDeltas].sort((a, b) => a - b);
    const targetAdvances = this.uniqueSourceFramesDisplayed + this.bitmapMissRepeats;
    const bitmapMissRatio =
      targetAdvances > 0
        ? Number((this.bitmapMissRepeats / targetAdvances).toFixed(4))
        : 0;

    return {
      rafCallbacks: this.rafCallbacks,
      uniqueSourceFramesDisplayed: this.uniqueSourceFramesDisplayed,
      refreshRateRedraws: this.refreshRateRedraws,
      bitmapMissRepeats: this.bitmapMissRepeats,
      skippedSourceFrames: this.skippedSourceFrames,
      decodeFailures: this.decodeFailures,
      stationaryHoldDraws: this.stationaryHoldDraws,
      decodeLatencyMs: {
        samples: dSorted.length,
        p50: percentile(dSorted, 0.5),
        p95: percentile(dSorted, 0.95),
        max: dSorted.length > 0 ? Number(dSorted[dSorted.length - 1].toFixed(2)) : 0,
      },
      rafDeltaMs: {
        samples: rSorted.length,
        p50: percentile(rSorted, 0.5),
        p95: percentile(rSorted, 0.95),
        max: rSorted.length > 0 ? Number(rSorted[rSorted.length - 1].toFixed(2)) : 0,
        over20ms: rSorted.filter((v) => v > 20).length,
        over33ms: rSorted.filter((v) => v > 33).length,
      },
      bitmapMissRatio,
    };
  }
}
