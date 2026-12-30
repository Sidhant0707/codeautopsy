"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ARCHIVE_SOCKET_UV,
  ARCHIVE_STILLS,
  ARCHIVE_TIMING,
  ProgressiveArchiveLoader,
  type ArchiveFrameRecord,
  type ArchiveSocketCoords,
} from "@/lib/archive/manifest";
import {
  BYTES_PER_BITMAP_EST,
  DEFAULT_LOOKAHEAD,
  DEFAULT_LRU_CAP,
} from "@/lib/archive/lru-decoder";
import type { PlaybackMetricsSummary } from "@/lib/archive/playback-metrics";
import styles from "./ArchiveHero.module.css";

// Cap the wait for the first paint, independently of the background download budget.
const ENTRY_WAIT_MS = 350;

const STEPS = [
  {
    step: 1,
    eyebrow: "01 / 02 · DIRECT SOURCE IMPORT",
    title: "Where does chat check usage?",
    body: "app/api/chat/route.ts imports checkUsageLimit from lib/usage.ts.",
    prevLabel: "Back",
    nextLabel: "Next import",
    img: ARCHIVE_STILLS.step1,
    sourceUrl:
      "https://github.com/Sidhant0707/codeautopsy/blob/9ef88cd/app/api/chat/route.ts",
  },
  {
    step: 2,
    eyebrow: "02 / 02 · DIRECT SOURCE IMPORT",
    title: "Where do the limits come from?",
    body: "lib/usage.ts imports FREE_DAILY_LIMIT and PRO_DAILY_LIMIT from lib/constants.ts.",
    prevLabel: "Previous",
    nextLabel: "Back to analysis",
    img: ARCHIVE_STILLS.step2,
    sourceUrl:
      "https://github.com/Sidhant0707/codeautopsy/blob/9ef88cd/lib/usage.ts",
  },
] as const;

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / Math.max(1e-6, e1 - e0));
  return t * t * (3 - 2 * t);
};
const easeCubic = (t: number) => {
  const c = clamp01(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
};
const isPortraitMode = () =>
  typeof window !== "undefined" &&
  (window.innerWidth < 768 ||
    window.innerWidth / Math.max(1, window.innerHeight) < 1.25);
function shouldUseStills() {
  return typeof window === "undefined" ||
    process.env.NEXT_PUBLIC_ARCHIVE_STATIC_ONLY === "true" ||
    new URLSearchParams(window.location.search).get("static") === "1" ||
    typeof window.createImageBitmap !== "function" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function projectRect(
  uv: readonly [number, number],
  natW: number,
  natH: number,
  boxW: number,
  boxH: number,
  fit: "cover" | "contain",
  alignY: number,
) {
  const scale =
    fit === "contain"
      ? Math.min(boxW / natW, boxH / natH)
      : Math.max(boxW / natW, boxH / natH);
  const drawW = natW * scale;
  const drawH = natH * scale;
  const offX = (boxW - drawW) * 0.5;
  const offY = (boxH - drawH) * alignY;
  return { x: offX + uv[0] * drawW, y: offY + uv[1] * drawH };
}

function getExampleFit(): { fit: "cover" | "contain"; alignY: number } {
  if (typeof window === "undefined") return { fit: "cover", alignY: 0.5 };
  if (window.innerWidth < 768) return { fit: "contain", alignY: 0.36 };
  if (window.innerWidth / Math.max(1, window.innerHeight) <= 1.5) {
    return { fit: "contain", alignY: 0.42 };
  }
  return { fit: "cover", alignY: 0.5 };
}

interface DiagSnapshot {
  stage: string;
  lruSize: number;
  peakBitmaps: number;
  blobBytes: number;
  holdDraws: number;
  transitionDraws: number;
  lastSummary: PlaybackMetricsSummary | null;
  logs: string[];
}

export interface ArchiveExampleModalProps {
  onClose: () => void;
  debugMode?: boolean;
}

export default function ArchiveExampleModal({
  onClose,
  debugMode = false,
}: ArchiveExampleModalProps) {
  const [step, setStep] = useState<0 | 1>(0);
  const [announcement, setAnnouncement] = useState(
    `Step 1 of 2: ${STEPS[0].title}`,
  );
  const [fallbackMsg, setFallbackMsg] = useState<string>("");
  const [diag, setDiag] = useState<DiagSnapshot>({
    stage: "static_ready",
    lruSize: 0,
    peakBitmaps: 0,
    blobBytes: 0,
    holdDraws: 0,
    transitionDraws: 0,
    lastSummary: null,
    logs: [],
  });

  const dialogRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bridgeRef = useRef<HTMLImageElement>(null);
  const imgS1Ref = useRef<HTMLImageElement>(null);
  const imgS2Ref = useRef<HTMLImageElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const nextBtnRef = useRef<HTMLButtonElement>(null);

  const svgRef = useRef<SVGSVGElement>(null);
  const dotRouteRef = useRef<HTMLDivElement>(null);
  const pillRouteRef = useRef<HTMLDivElement>(null);
  const dotUsageRef = useRef<HTMLDivElement>(null);
  const pillUsageRef = useRef<HTMLDivElement>(null);
  const dotConstRef = useRef<HTMLDivElement>(null);
  const pillConstRef = useRef<HTMLDivElement>(null);

  const loaderRef = useRef<ProgressiveArchiveLoader | null>(null);
  const rafRef = useRef<number | null>(null);
  const entryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turnProgressRef = useRef(0);
  const opTokenRef = useRef(0);
  const stepRef = useRef<0 | 1>(0);
  const simulateFaultRef = useRef(false);
  const mountedRef = useRef(true);
  const isSettledHoldRef = useRef(true);
  const holdDrawsRef = useRef(0);
  const transitionDrawsRef = useRef(0);
  const turnPreloadStartedRef = useRef(false);

  const pushLog = useCallback(
    (msg: string) => {
      if (!debugMode) return;
      setDiag((prev) => ({ ...prev, logs: [...prev.logs.slice(-8), msg] }));
    },
    [debugMode],
  );

  const syncDiag = useCallback(
    (stageOverride?: string, summary?: PlaybackMetricsSummary | null) => {
      if (!debugMode || !loaderRef.current) return;
      const loader = loaderRef.current;
      const dec = loader.decoder;
      const nextStage = stageOverride ?? loader.currentStage;
      const snap = {
        stage: nextStage,
        canPlayTurn: loader.canPlayTurn,
        entryReady: loader.entrySequence.length > 0 && loader.currentStage !== "static_ready" && loader.currentStage !== "fallback" && loader.currentStage !== "cancelled",
        lruSize: dec.size,
        peakBitmaps: dec.peakCount,
        blobBytes: dec.totalBlobBytes,
        holdDraws: holdDrawsRef.current,
        transitionDraws: transitionDrawsRef.current,
      };
      (window as unknown as Record<string, unknown>).__ARCHIVE_M3_STATE__ = snap;
      setDiag((prev) => ({
        ...prev,
        stage: nextStage,
        lruSize: dec.size,
        peakBitmaps: dec.peakCount,
        blobBytes: dec.totalBlobBytes,
        holdDraws: holdDrawsRef.current,
        transitionDraws: transitionDrawsRef.current,
        lastSummary: summary !== undefined ? summary : prev.lastSummary,
      }));
    },
    [debugMode],
  );

  const ensureTurnPreload = useCallback(() => {
    const loader = loaderRef.current;
    if (!loader || turnPreloadStartedRef.current || shouldUseStills()) return;
    if (loader.currentStage !== "entry_ready") return;
    turnPreloadStartedRef.current = true;
    void loader.preloadTurn().then((turnRes) => {
      if (!mountedRef.current || loaderRef.current !== loader) return;
      pushLog(`Turn stage: ${turnRes.stage}`);
      syncDiag(turnRes.stage);
    });
  }, [pushLog, syncDiag]);

  const revealExample = useCallback(() => {
    if (entryTimerRef.current !== null) {
      clearTimeout(entryTimerRef.current);
      entryTimerRef.current = null;
    }
    dialogRef.current?.removeAttribute("data-awaiting-entry");
  }, []);

  // Cancelling the clock must not uncover the previous still during a reversal.
  const stopAnim = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (imgS1Ref.current) imgS1Ref.current.style.opacity = "";
    if (bridgeRef.current) {
      bridgeRef.current.style.opacity = "0";
      bridgeRef.current.style.transform = "none";
    }
  }, []);

  const drawBitmap = useCallback((bmp: ImageBitmap) => {
    const canvas = canvasRef.current;
    const frame = frameRef.current;
    if (!canvas || !frame) return false;
    const rect = frame.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const tw = Math.max(1, Math.round(rect.width * dpr));
    const th = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, tw, th);

    const { fit, alignY } = getExampleFit();
    const scale =
      fit === "contain"
        ? Math.min(tw / bmp.width, th / bmp.height)
        : Math.max(tw / bmp.width, th / bmp.height);
    const dw = bmp.width * scale;
    const dh = bmp.height * scale;
    ctx.drawImage(bmp, (tw - dw) * 0.5, (th - dh) * alignY, dw, dh);
    if (isSettledHoldRef.current) {
      holdDrawsRef.current += 1;
      loaderRef.current?.decoder.metrics.recordStationaryHoldDraw();
    } else {
      transitionDrawsRef.current += 1;
    }
    return true;
  }, []);

  const positionSocket = useCallback(
    (
      dot: HTMLDivElement | null,
      pill: HTMLDivElement | null,
      pt: { x: number; y: number },
      alpha: number,
      bw: number,
      bh: number,
      offsetX: number,
      offsetY: number,
    ): string => {
      if (!dot || !pill) return "";
      const visible = pt.x >= -10 && pt.x <= bw + 10 && pt.y >= -10 && pt.y <= bh + 10;
      const op = visible ? Math.max(0, Math.min(1, alpha)) : 0;
      dot.style.left = `${pt.x}px`;
      dot.style.top = `${pt.y}px`;
      dot.style.opacity = op.toFixed(3);

      const pillW = pill.offsetWidth || 152;
      const pillH = pill.offsetHeight || 28;
      const px = Math.max(8, Math.min(bw - pillW - 8, pt.x + offsetX - pillW / 2));
      const py = Math.max(66, Math.min(bh - 150, pt.y + offsetY));
      pill.style.left = `${px}px`;
      pill.style.top = `${py}px`;
      pill.style.opacity = op.toFixed(3);

      if (op <= 0.02) return "";
      const ax = Math.max(px + 12, Math.min(px + pillW - 12, pt.x));
      const ay = py > pt.y ? py - pillH / 2 : py + pillH / 2;
      return `<line x1="${pt.x.toFixed(1)}" y1="${pt.y.toFixed(1)}" x2="${ax.toFixed(1)}" y2="${ay.toFixed(1)}" stroke="rgba(213,230,91,${(0.55 * op).toFixed(3)})" stroke-width="1" />`;
    },
    [],
  );

  const updateExampleLabels = useCallback(
    (
      sockets: ArchiveSocketCoords,
      aRoute: number,
      aUsage: number,
      aConst: number,
      turnU = 0,
    ) => {
      const frame = frameRef.current;
      const svg = svgRef.current;
      if (!frame || !svg) return;
      const rect = frame.getBoundingClientRect();
      const bw = rect.width;
      const bh = rect.height;
      if (bw < 10 || bh < 10) return;

      svg.setAttribute("viewBox", `0 0 ${bw} ${bh}`);
      const { fit, alignY } = getExampleFit();
      const isNarrow = bw < 560;
      const r = projectRect(sockets.route, 1440, 900, bw, bh, fit, alignY);
      const u = projectRect(sockets.usage, 1440, 900, bw, bh, fit, alignY);
      const c = projectRect(sockets.constants, 1440, 900, bw, bh, fit, alignY);

      const gap = isNarrow ? 56 : bw < 1024 ? 72 : 96;
      // Keep persistent lib/usage.ts label anchored and clear of neighbors across the 650 ms turn
      const usageOffX = isNarrow
        ? -26 - 10 * turnU
        : bw < 1024
          ? -10 + 18 * turnU
          : 0;
      const constOffX = isNarrow ? 30 : 0;

      const lines = [
        positionSocket(
          dotRouteRef.current,
          pillRouteRef.current,
          r,
          aRoute,
          bw,
          bh,
          isNarrow ? 36 : 52,
          -gap,
        ),
        positionSocket(
          dotUsageRef.current,
          pillUsageRef.current,
          u,
          aUsage,
          bw,
          bh,
          usageOffX,
          -gap - (isNarrow ? 24 * smoothstep(0.3, 0.65, turnU) : 0),
        ),
        positionSocket(
          dotConstRef.current,
          pillConstRef.current,
          c,
          aConst,
          bw,
          bh,
          constOffX,
          -gap,
        ),
      ].join("");

      svg.innerHTML = lines;
    },
    [positionSocket],
  );

  const settleStaticHold = useCallback(
    (idx: 0 | 1) => {
      stopAnim();
      turnProgressRef.current = idx;
      if (imgS1Ref.current) imgS1Ref.current.classList.toggle(styles.exampleImgActive, idx === 0);
      if (imgS2Ref.current) imgS2Ref.current.classList.toggle(styles.exampleImgActive, idx === 1);
      const still = idx === 0 ? imgS1Ref.current : imgS2Ref.current;
      const canvas = canvasRef.current;
      if (canvas && !canvas.hidden && still) {
        // Leave the final painted frame on screen until its replacement is decoded.
        const token = opTokenRef.current;
        void still
          .decode()
          .then(() => {
            if (
              mountedRef.current &&
              token === opTokenRef.current &&
              isSettledHoldRef.current &&
              stepRef.current === idx
            ) {
              canvas.hidden = true;
            }
          })
          .catch(() => {
            // Keep the painted endpoint if the high-resolution image fails.
          });
      }
      if (headerRef.current) headerRef.current.style.opacity = "1";
      if (footerRef.current) footerRef.current.style.opacity = "1";

      const spec = idx === 0 ? ARCHIVE_SOCKET_UV.step1 : ARCHIVE_SOCKET_UV.step2;
      updateExampleLabels(
        {
          route: [...spec.route],
          usage: [...spec.usage],
          constants: [...spec.constants],
        },
        idx === 0 ? 1 : 0,
        1, // Persistent lib/usage.ts identity
        idx === 1 ? 1 : 0,
        idx,
      );

      // Flush decoded GPU/CPU bitmaps while resting on crisp high-res A still
      isSettledHoldRef.current = true;
      revealExample();
      loaderRef.current?.decoder.flushDecodedBitmaps();
      syncDiag(idx === 0 ? "step_1_hold_A" : "step_2_hold_A");
    },
    [stopAnim, updateExampleLabels, syncDiag, revealExample],
  );

  const playMobileBridge = useCallback(
    (isRev: boolean, onDone: () => void) => {
      stopAnim();
      const myTok = opTokenRef.current;
      const bridge = bridgeRef.current;
      const s1 = imgS1Ref.current;
      if (!bridge || !s1) {
        onDone();
        return;
      }
      const tStart = performance.now();
      isSettledHoldRef.current = false;
      const spec = ARCHIVE_SOCKET_UV.step1;
      const tick = (now: number) => {
        if (myTok !== opTokenRef.current || !mountedRef.current) return;
        const rawU = clamp01((now - tStart) / ARCHIVE_TIMING.entryMs);
        const u = isRev ? 1 - rawU : rawU;
        const e = easeCubic(u);

        bridge.style.opacity = (1 - smoothstep(0.0, 0.36, u)).toFixed(3);
        bridge.style.transform = `translate3d(0, ${(-28 * e).toFixed(1)}px, 0) scale(${(1 + 0.04 * e).toFixed(4)})`;
        s1.classList.add(styles.exampleImgActive);
        s1.style.opacity = smoothstep(0.28, 0.84, u).toFixed(3);
        if (headerRef.current) headerRef.current.style.opacity = smoothstep(0.18, 0.85, u).toFixed(3);
        if (footerRef.current) footerRef.current.style.opacity = smoothstep(0.28, 0.96, u).toFixed(3);
        updateExampleLabels(
          { route: [...spec.route], usage: [...spec.usage], constants: [...spec.constants] },
          smoothstep(0.32, 1, u),
          smoothstep(0.32, 1, u),
          0,
          0,
        );
        if (entryTimerRef.current !== null) revealExample();
        if (rawU < 1) {
          rafRef.current = requestAnimationFrame(tick);
        } else {
          rafRef.current = null;
          s1.style.opacity = "";
          bridge.style.opacity = "0";
          bridge.style.transform = "none";
          onDone();
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [stopAnim, updateExampleLabels, revealExample],
  );

  const playB1Transition = useCallback(
    (
      kind: "entry_fwd" | "entry_rev" | "turn_fwd" | "turn_rev",
      onDone: (summary: PlaybackMetricsSummary | null) => void,
    ) => {
      stopAnim();
      const myTok = opTokenRef.current;
      const loader = loaderRef.current;
      if (!loader || shouldUseStills()) {
        onDone(null);
        return;
      }

      const isEntry = kind === "entry_fwd" || kind === "entry_rev";
      if (isEntry && isPortraitMode()) {
        playMobileBridge(kind === "entry_rev", () => onDone(null));
        return;
      }

      const seq: readonly ArchiveFrameRecord[] = isEntry
        ? loader.entrySequence
        : loader.turnSequence;
      if (seq.length === 0) {
        onDone(null);
        return;
      }

      const isRev = kind === "entry_rev" || kind === "turn_rev";
      const durMs = isEntry ? ARCHIVE_TIMING.entryMs : ARCHIVE_TIMING.turnMs;
      const dir: 1 | -1 = isRev ? -1 : 1;
      // Previous/Next can interrupt a turn. Resume at the frame actually on screen.
      const startU = isEntry ? (isRev ? 1 : 0) : turnProgressRef.current;
      const startIdx = Math.round(startU * (seq.length - 1));

      // Pre-decode initial sliding window before showing canvas
      const warm: Promise<ImageBitmap | null>[] = [];
      for (let k = 0; k < DEFAULT_LOOKAHEAD + 2; k++) {
        const frame = seq[startIdx + dir * k];
        if (!frame) break;
        warm.push(loader.decoder.requestDecode(frame.id));
      }

      isSettledHoldRef.current = false;
      const canvas = canvasRef.current;
      loader.decoder.metrics.startSegment();
      let hasDrawnFrame = false;

      Promise.all(warm.slice(0, 3)).then(() => {
        if (myTok !== opTokenRef.current || !mountedRef.current) return;
        // Start at the first paint so a busy main thread cannot skip the first frame.
        let tStart: number | undefined;
        let lastNow = performance.now();
        const tick = (now: number) => {
          if (myTok !== opTokenRef.current || !mountedRef.current) return;
          if (loader.decoder.failedCount > 0) {
            const summary = loader.decoder.metrics.summary();
            loader.cancel();
            setFallbackMsg("Animation unavailable. Showing high-resolution static views.");
            onDone(summary);
            return;
          }
          const dt = Math.max(0, now - lastNow);
          lastNow = now;
          tStart ??= now;
          const u = clamp01(startU + (dir * (now - tStart)) / durMs);
          const idx = Math.min(
            seq.length - 1,
            Math.max(0, Math.round(u * (seq.length - 1))),
          );
          const fRec = seq[idx];

          for (let k = 1; k <= DEFAULT_LOOKAHEAD; k++) {
            const ni = idx + dir * k;
            if (ni >= 0 && ni < seq.length) {
              void loader.decoder.requestDecode(seq[ni].id);
            }
          }

          const bmp = loader.decoder.get(fRec.id);
          if (bmp) {
            if (!drawBitmap(bmp)) {
              loader.cancel();
              setFallbackMsg("Animation unavailable. Showing high-resolution static views.");
              onDone(loader.decoder.metrics.summary());
              return;
            }
            if (!hasDrawnFrame && canvas) {
              canvas.hidden = false;
              if (isEntry) revealExample();
            }
            if (!isEntry) turnProgressRef.current = idx / Math.max(1, seq.length - 1);
            hasDrawnFrame = true;
            loader.decoder.metrics.recordTick(idx, dir, "rendered", dt);
          } else if (hasDrawnFrame) {
            // The canvas retains the last frame even if its bitmap was evicted.
            loader.decoder.metrics.recordTick(idx, dir, "held", dt);
          } else {
            loader.decoder.metrics.recordTick(idx, dir, "dropped", dt);
          }

          if (bmp && isEntry) {
            const ms = ARCHIVE_TIMING.entryMs * u;
            const aS1 = smoothstep(180, 450, ms);
            if (headerRef.current)
              headerRef.current.style.opacity = smoothstep(140, 400, ms).toFixed(3);
            if (footerRef.current)
              footerRef.current.style.opacity = aS1.toFixed(3);
            updateExampleLabels(fRec.sockets, aS1, aS1, 0, 0);
          } else if (bmp) {
            const ms = ARCHIVE_TIMING.turnMs * u;
            const aRoute = 1 - smoothstep(0, 165, ms);
            const aConst = smoothstep(380, 600, ms);
            updateExampleLabels(fRec.sockets, aRoute, 1, aConst, u);
          }

          if (isRev ? u > 0 : u < 1) {
            rafRef.current = requestAnimationFrame(tick);
          } else {
            rafRef.current = null;
            onDone(loader.decoder.metrics.summary());
          }
        };
        rafRef.current = requestAnimationFrame(tick);
      });
    },
    [stopAnim, playMobileBridge, drawBitmap, updateExampleLabels, revealExample],
  );

  const handleClose = useCallback(() => {
    opTokenRef.current += 1;
    loaderRef.current?.markUserInteracted();
    loaderRef.current?.cancel();
    stopAnim();
    onClose();
  }, [onClose, stopAnim]);

  const goStep = useCallback(
    (target: 0 | 1) => {
      if (target === stepRef.current) return;
      loaderRef.current?.markUserInteracted();
      opTokenRef.current += 1;
      const myTok = opTokenRef.current;
      stepRef.current = target;
      setStep(target);
      setAnnouncement(`Step ${STEPS[target].step} of 2: ${STEPS[target].title}`);

      const loader = loaderRef.current;
      if (loader && loader.canPlayTurn && !shouldUseStills()) {
        playB1Transition(target === 1 ? "turn_fwd" : "turn_rev", (summary) => {
          if (myTok === opTokenRef.current && mountedRef.current) {
            settleStaticHold(target);
            syncDiag(undefined, summary);
          }
        });
      } else {
        settleStaticHold(target);
        // If user interrupted entry playback after entry_ready arrived, keep turn preload running!
        ensureTurnPreload();
      }
    },
    [playB1Transition, settleStaticHold, syncDiag, ensureTurnPreload],
  );

  // Stage 0 -> Stage 1 -> Stage 2 lifecycle on mount
  useEffect(() => {
    mountedRef.current = true;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const rafFocus = requestAnimationFrame(() => nextBtnRef.current?.focus());

    const staticOnly = shouldUseStills();
    const loader = new ProgressiveArchiveLoader({
      reducedMotion: staticOnly,
      fetchImpl: (input, init) => {
        if (simulateFaultRef.current) {
          return Promise.reject(new Error("Simulated network failure"));
        }
        return fetch(input, init);
      },
      onStageChange: (st, detail) => {
        if (!mountedRef.current) return;
        syncDiag(st);
        if (st === "fallback" && detail) {
          setFallbackMsg(
            `Animation unavailable (${detail}). Showing high-resolution static views.`,
          );
          pushLog(`Fallback: ${detail}`);
        }
      },
    });
    loaderRef.current = loader;

    const myTok = opTokenRef.current;
    turnPreloadStartedRef.current = false;
    // Show either the entry or Step 1, never Step 1 followed by a late entry.
    // A timeout can also happen while the first bitmaps are being decoded.
    const skipEntry = () => {
      if (myTok !== opTokenRef.current || entryTimerRef.current === null) return;
      opTokenRef.current += 1;
      settleStaticHold(stepRef.current);
      ensureTurnPreload();
    };
    if (staticOnly) {
      settleStaticHold(0);
    } else {
      entryTimerRef.current = setTimeout(skipEntry, ENTRY_WAIT_MS);
    }
    void loader.loadEntry().then((entryRes) => {
      if (!mountedRef.current || loaderRef.current !== loader) return;
      pushLog(`Entry stage: ${entryRes.stage}`);
      if (entryRes.stage !== "entry_ready") {
        skipEntry();
        return;
      }

      // Only auto-play entry if the visitor has NOT already interacted and this token is still current.
      if (myTok === opTokenRef.current && entryRes.canPlayEntry && loader.shouldAutoPlayEntry()) {
        playB1Transition("entry_fwd", (summary) => {
          if (!mountedRef.current || loaderRef.current !== loader) return;
          if (myTok === opTokenRef.current) {
            settleStaticHold(0);
            syncDiag(undefined, summary);
          }
          // Stage 2: always start turn preload even if user interrupted entry mid-flight
          ensureTurnPreload();
        });
      } else {
        // User interacted before entry finished loading: NEVER replay entry, immediately preload turn!
        ensureTurnPreload();
      }
    });

    const onResize = () => {
      if (entryTimerRef.current === null && isSettledHoldRef.current) {
        settleStaticHold(stepRef.current);
      }
    };
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onMotionChange = () => {
      if (!motion.matches) return;
      opTokenRef.current += 1;
      loader.cancel();
      settleStaticHold(stepRef.current);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
      } else if (e.key === "ArrowRight") {
        goStep(1);
      } else if (e.key === "ArrowLeft") {
        goStep(0);
      } else if (e.key === "Tab" && dialogRef.current) {
        skipEntry();
        const items = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]):not([hidden]), a[href]',
          ),
        );
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    motion.addEventListener("change", onMotionChange);

    return () => {
      mountedRef.current = false;
      opTokenRef.current += 1;
      if (entryTimerRef.current !== null) clearTimeout(entryTimerRef.current);
      entryTimerRef.current = null;
      cancelAnimationFrame(rafFocus);
      stopAnim();
      loader.cancel();
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKeyDown);
      motion.removeEventListener("change", onMotionChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runTenCycleBench = useCallback(async () => {
    const loader = loaderRef.current;
    if (!loader || !loader.canPlayTurn) {
      pushLog("Bench skipped: turn frames not loaded.");
      return;
    }
    loader.decoder.metrics.reset();
    pushLog("Running 10 fwd/rev 650 ms cycles…");
    for (let c = 1; c <= 10; c++) {
      await new Promise<void>((res) => {
        stepRef.current = 1;
        setStep(1);
        playB1Transition("turn_fwd", () => {
          settleStaticHold(1);
          res();
        });
      });
      await new Promise<void>((res) => {
        stepRef.current = 0;
        setStep(0);
        playB1Transition("turn_rev", () => {
          settleStaticHold(0);
          res();
        });
      });
    }
    const summary = loader.decoder.metrics.summary();
    (window as unknown as Record<string, unknown>).__ARCHIVE_M3_BENCH__ = {
      ...summary,
      peakBitmaps: loader.decoder.peakCount,
      lruCap: DEFAULT_LRU_CAP,
      blobBytes: loader.decoder.totalBlobBytes,
    };
    syncDiag("bench_done", summary);
    pushLog(
      `Done: uniq=${summary.uniqueSourceFramesDisplayed} rr=${summary.refreshRateRedraws} miss=${summary.bitmapMissRepeats} skip=${summary.skippedSourceFrames} fail=${summary.decodeFailures} holdDraws=${summary.stationaryHoldDraws} p95=${summary.rafDeltaMs.p95}ms`,
    );
  }, [playB1Transition, settleStaticHold, syncDiag, pushLog]);

  const active = STEPS[step];

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="archive-ex-title"
      data-awaiting-entry=""
      className={styles.exampleDialog}
    >
      <div className={styles.srOnly} role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <div className={styles.exampleStage} aria-hidden="true" ref={frameRef}>
        <Image
          ref={bridgeRef}
          src={ARCHIVE_STILLS.heroMobile}
          alt=""
          fill
          unoptimized
          sizes="100vw"
          className={styles.mobileBridgeHero}
        />
        <Image
          ref={imgS1Ref}
          src={ARCHIVE_STILLS.step1}
          loading="eager"
          alt=""
          fill
          unoptimized
          sizes="100vw"
          className={`${styles.exampleImg} ${styles.exampleImgActive}`}
        />
        <Image
          ref={imgS2Ref}
          src={ARCHIVE_STILLS.step2}
          loading="eager"
          alt=""
          fill
          unoptimized
          sizes="100vw"
          className={styles.exampleImg}
        />
        <canvas ref={canvasRef} className={styles.exampleCanvas} hidden />
        <div className={styles.exampleVignette} />

        <div className={styles.socketLayer}>
          <svg ref={svgRef} className={styles.leaderSvg} preserveAspectRatio="none" />
          <div ref={dotRouteRef} className={styles.socketDot} />
          <div ref={pillRouteRef} className={styles.socketPill}>
            app/api/chat/route.ts
          </div>
          <div ref={dotUsageRef} className={styles.socketDot} />
          <div ref={pillUsageRef} className={styles.socketPill}>
            lib/usage.ts
          </div>
          <div ref={dotConstRef} className={styles.socketDot} />
          <div ref={pillConstRef} className={styles.socketPill}>
            lib/constants.ts
          </div>
        </div>
      </div>

      <header ref={headerRef} className={styles.exampleHeader}>
        <div className={styles.exampleHeaderInner}>
          <div className={styles.exampleBrand}>
            <Image
              src={ARCHIVE_STILLS.logoMark}
              alt=""
              width={40}
              height={22}
              unoptimized
              style={{ height: 22, width: "auto" }}
            />
            <span>CodeAutopsy</span>
          </div>
          <div className={styles.exampleBreadcrumb}>
            CODEAUTOPSY / EXAMPLE / 9ef88cd
          </div>
          <button type="button" className={styles.navClose} onClick={handleClose}>
            Close example <span aria-hidden="true">×</span>
          </button>
        </div>
      </header>

      {fallbackMsg && (
        <div className={styles.fallbackBanner} role="status">
          {fallbackMsg}
        </div>
      )}

      <footer ref={footerRef} className={styles.exampleFooter}>
        <div className={styles.exampleFooterInner}>
          <div className={styles.exampleCopy}>
            <div className={styles.exampleEyebrow}>{active.eyebrow}</div>
            <h2 id="archive-ex-title" className={styles.exampleTitle}>
              {active.title}
            </h2>
            <p className={styles.exampleBody}>{active.body}</p>
            <a
              href={active.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.exampleSourceLink}
            >
              View source at 9ef88cd
            </a>
          </div>

          <div className={styles.exampleControls}>
            <button
              type="button"
              className={styles.btnPrev}
              onClick={() => (step === 0 ? handleClose() : goStep(0))}
            >
              {active.prevLabel}
            </button>
            <button
              ref={nextBtnRef}
              type="button"
              className={`${styles.btnPrimary} ${styles.btnExampleNext}`}
              onClick={() => (step === 0 ? goStep(1) : handleClose())}
            >
              <span>{active.nextLabel}</span>
              <span aria-hidden="true">→</span>
            </button>
          </div>
        </div>
      </footer>

      {debugMode && (
        <aside className={styles.diagPanel} aria-label="M3 diagnostics">
          <div className={styles.diagHead}>
            <span>M3 B1+A DIAGNOSTICS</span>
            <button
              type="button"
              className={styles.diagClose}
              onClick={() => setDiag((d) => ({ ...d, logs: [] }))}
              aria-label="Clear log"
            >
              ×
            </button>
          </div>
          <div className={styles.diagGrid}>
            <span>
              Stage: <strong>{diag.stage}</strong>
            </span>
            <span>
              LRU:{" "}
              <strong>
                {diag.lruSize} / {DEFAULT_LRU_CAP}
              </strong>
            </span>
            <span>
              Peak:{" "}
              <strong>
                {diag.peakBitmaps} (
                {((diag.peakBitmaps * BYTES_PER_BITMAP_EST) / (1024 * 1024)).toFixed(1)} MiB)
              </strong>
            </span>
            <span>
              Blobs: <strong>{(diag.blobBytes / 1024).toFixed(0)} KB</strong>
            </span>
            <span>
              Hold draws: <strong>{diag.holdDraws}</strong>
            </span>
            <span>
              rAF p95:{" "}
              <strong>
                {diag.lastSummary ? `${diag.lastSummary.rafDeltaMs.p95} ms` : "—"}
              </strong>
            </span>
            <span>
              Unique frames:{" "}
              <strong>
                {diag.lastSummary ? diag.lastSummary.uniqueSourceFramesDisplayed : "—"}
              </strong>
            </span>
            <span>
              Refresh redraws:{" "}
              <strong>
                {diag.lastSummary ? diag.lastSummary.refreshRateRedraws : "—"}
              </strong>
            </span>
            <span>
              Miss / Skip:{" "}
              <strong>
                {diag.lastSummary
                  ? `${diag.lastSummary.bitmapMissRepeats} / ${diag.lastSummary.skippedSourceFrames}`
                  : "—"}
              </strong>
            </span>
            <span>
              Decode fails:{" "}
              <strong>{diag.lastSummary ? diag.lastSummary.decodeFailures : "—"}</strong>
            </span>
          </div>
          <div className={styles.diagActions}>
            <button type="button" className={styles.diagBtn} onClick={() => void runTenCycleBench()}>
              Run 10-Cycle Bench
            </button>
            <button
              type="button"
              className={styles.diagBtn}
              onClick={() => {
                simulateFaultRef.current = true;
                loaderRef.current?.cancel();
                setFallbackMsg(
                  "Animation unavailable (Simulated network failure). Showing high-resolution static views.",
                );
                pushLog("Fault injected -> static A fallback");
              }}
            >
              Simulate Fault
            </button>
          </div>
          <pre className={styles.diagLog}>{diag.logs.join("\n") || "Ready."}</pre>
        </aside>
      )}
    </div>
  );
}
