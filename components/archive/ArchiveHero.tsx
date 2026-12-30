"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ARCHIVE_SOCKET_UV, ARCHIVE_STILLS } from "@/lib/archive/manifest";
import styles from "./ArchiveHero.module.css";

interface PointPx {
  x: number;
  y: number;
}

interface PillLayout {
  left: number;
  top: number;
  text: string;
  alignRight?: boolean;
  leaderPath: string;
}

function projectCover(
  uv: readonly [number, number],
  natW: number,
  natH: number,
  boxW: number,
  boxH: number,
  alignY: number,
): PointPx {
  const scale = Math.max(boxW / natW, boxH / natH);
  const drawW = natW * scale;
  const drawH = natH * scale;
  const offX = (boxW - drawW) * 0.5;
  const offY = (boxH - drawH) * alignY;
  return { x: offX + uv[0] * drawW, y: offY + uv[1] * drawH };
}

export default function ArchiveHeroBackdrop({
  activeMode,
  isShortLaptop,
}: {
  activeMode: "github" | "zip";
  isShortLaptop: boolean;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [routeDot, setRouteDot] = useState<PointPx | null>(null);
  const [usageDot, setUsageDot] = useState<PointPx | null>(null);
  const [routePill, setRoutePill] = useState<PillLayout | null>(null);
  const [usagePill, setUsagePill] = useState<PillLayout | null>(null);
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 1440, h: 900 });

  const recompute = useCallback(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    const bw = rect.width;
    const bh = rect.height;
    if (bw < 10 || bh < 10) return;

    // Match the picture source even when the form makes the stage taller.
    const isMobile = window.matchMedia("(max-width: 767px), (max-aspect-ratio: 1/1)").matches;
    const isLaptop = !isMobile && window.innerWidth >= 1024 && window.innerHeight <= 760;

    const spec = isMobile
      ? ARCHIVE_SOCKET_UV.heroMobile
      : isLaptop
        ? ARCHIVE_SOCKET_UV.heroLaptop
        : ARCHIVE_SOCKET_UV.heroDesktop;

    const alignY = 1.0; // object-position: center bottom
    const r = projectCover(spec.route, spec.w, spec.h, bw, bh, alignY);
    const u = projectCover(spec.usage, spec.w, spec.h, bw, bh, alignY);

    setBoxSize({ w: bw, h: bh });
    setRouteDot(r);
    setUsageDot(u);

    if (isMobile) {
      const rTop = Math.max(20, r.y - 62);
      const uTop = Math.max(20, u.y - 62);
      setRoutePill({
        left: Math.max(10, Math.min(bw - 130, r.x - 10)),
        top: rTop,
        text: "chat/route.ts",
        leaderPath: `M ${r.x} ${r.y} L ${Math.min(bw - 40, r.x + 26)} ${rTop + 13}`,
      });
      setUsagePill({
        left: Math.max(10, Math.min(bw - 122, u.x - 98)),
        top: uTop,
        text: "lib/usage.ts",
        leaderPath: `M ${u.x} ${u.y} L ${Math.max(40, u.x - 24)} ${uTop + 13}`,
      });
    } else {
      const pillGap = isLaptop ? 66 : 74;
      const rLeft = Math.max(20, r.x - 56);
      const uLeft = Math.max(20, Math.min(bw - 170, u.x - 76));
      setRoutePill({
        left: rLeft,
        top: Math.max(88, r.y - pillGap),
        text: "chat/route.ts",
        leaderPath: `M ${r.x} ${r.y} L ${rLeft + 52} ${Math.max(88, r.y - pillGap) + 15}`,
      });
      setUsagePill({
        left: uLeft,
        top: Math.max(88, u.y - pillGap),
        text: "lib/usage.ts",
        leaderPath: `M ${u.x} ${u.y} L ${uLeft + 62} ${Math.max(88, u.y - pillGap) + 15}`,
      });
    }
  }, []);

  useEffect(() => {
    const raf = requestAnimationFrame(recompute);
    const onResize = () => recompute();
    const observer = new ResizeObserver(recompute);
    if (frameRef.current) observer.observe(frameRef.current);
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
    };
  }, [recompute, activeMode, isShortLaptop]);

  return (
    <div className={styles.archiveStage} aria-hidden="true">
      <div className={styles.archiveFrame} ref={frameRef}>
        <picture>
          <source
            media="(max-width: 767px), (max-aspect-ratio: 1/1)"
            srcSet={ARCHIVE_STILLS.heroMobile}
          />
          <source
            media="(min-width: 1024px) and (max-height: 760px)"
            srcSet={ARCHIVE_STILLS.heroLaptop}
          />
          <img
            ref={imgRef}
            src={ARCHIVE_STILLS.heroDesktop}
            alt=""
            width={1440}
            height={900}
            decoding="async"
            fetchPriority="high"
            onLoad={recompute}
            className={styles.archiveImg}
          />
        </picture>

        <div className={styles.localDisclosureScrim} />
        <div className={styles.edgeVignette} />

        <div className={styles.socketLayer}>
          {routeDot && usageDot && routePill && usagePill && (
            <>
              <svg
                className={styles.leaderSvg}
                viewBox={`0 0 ${Math.max(1, boxSize.w)} ${Math.max(1, boxSize.h)}`}
                preserveAspectRatio="none"
              >
                <path
                  d={routePill.leaderPath}
                  stroke="rgba(213, 230, 91, 0.55)"
                  strokeWidth="1"
                  fill="none"
                />
                <path
                  d={usagePill.leaderPath}
                  stroke="rgba(213, 230, 91, 0.55)"
                  strokeWidth="1"
                  fill="none"
                />
              </svg>
              <div
                className={styles.socketDot}
                style={{ left: `${routeDot.x}px`, top: `${routeDot.y}px` }}
              />
              <div
                className={styles.socketPill}
                style={{ left: `${routePill.left}px`, top: `${routePill.top}px` }}
              >
                {routePill.text}
              </div>
              <div
                className={styles.socketDot}
                style={{ left: `${usageDot.x}px`, top: `${usageDot.y}px` }}
              />
              <div
                className={styles.socketPill}
                style={{ left: `${usagePill.left}px`, top: `${usagePill.top}px` }}
              >
                {usagePill.text}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
