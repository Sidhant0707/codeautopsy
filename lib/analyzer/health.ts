// lib/analyzer/health.ts
//
// Health grade from three things a reviewer can check and fix:
//   1. Import cycles that run at load time (type-only and lazy imports excluded)
//   2. Hub files: imported by many files AND importing many files, so any
//      change to them ripples both ways. Widely used utilities are fine.
//   3. Share of oversized files.
// Calibrated on real repos (Flask, Zod, Excalidraw, Next.js and FastAPI apps)
// so a well-kept project lands in A/B and a tangled one in D/F.

export interface CodebaseMetrics {
  totalFiles: number;
  /** Number of runtime import cycles (groups of files importing each other in a loop). */
  circularDependencies: number;
  /** Files with at least HUB_MIN_EDGES importers and HUB_MIN_EDGES imports (barrel files excluded). */
  hubFiles: number;
  largeFilesCount: number;
  /**
   * False when no imports could be mapped (e.g. a language we can't parse yet).
   * The grade is then "N/A" instead of a misleading A.
   */
  graphAvailable?: boolean;
}

export const CYCLE_PENALTY = 8;
export const MAX_CYCLE_PENALTY = 30;
export const HUB_PENALTY = 3;
export const MAX_HUB_PENALTY = 15;
export const MAX_LARGE_FILE_PENALTY = 20;
export const HUB_MIN_EDGES = 10;

const BARREL_FILE = /(^|\/)(index\.[cm]?[jt]sx?|__init__\.py)$/;

/** Counts hub files: many importers and many imports. Re-export barrels don't count. */
export function countHubFiles(graph: Record<string, string[]>): number {
  const fanIn = new Map<string, number>();
  for (const targets of Object.values(graph)) {
    for (const t of targets) fanIn.set(t, (fanIn.get(t) ?? 0) + 1);
  }
  return Object.keys(graph).filter(
    (file) =>
      !BARREL_FILE.test(file) &&
      (fanIn.get(file) ?? 0) >= HUB_MIN_EDGES &&
      (graph[file]?.length ?? 0) >= HUB_MIN_EDGES,
  ).length;
}

export function calculateHealthGrade(metrics: CodebaseMetrics) {
  if (metrics.graphAvailable === false) {
    return {
      score: 0,
      grade: "N/A",
      color: "slate-500",
      status: "Not enough import data to grade",
    };
  }

  let score = 100;
  score -= Math.min(MAX_CYCLE_PENALTY, metrics.circularDependencies * CYCLE_PENALTY);
  score -= Math.min(MAX_HUB_PENALTY, metrics.hubFiles * HUB_PENALTY);

  const largeFileRatio = metrics.largeFilesCount / Math.max(1, metrics.totalFiles);
  score -= Math.min(MAX_LARGE_FILE_PENALTY, largeFileRatio * 40);

  score = Math.max(0, Math.min(100, Math.round(score)));

  let grade = "F";
  let color = "red-500";
  let status = "Critical Tech Debt";

  if (score >= 90) {
    grade = "A";
    color = "emerald-500";
    status = "Pristine Architecture";
  } else if (score >= 80) {
    grade = "B";
    color = "blue-500";
    status = "Solid Foundation";
  } else if (score >= 70) {
    grade = "C";
    color = "amber-500";
    status = "Moderate Coupling";
  } else if (score >= 60) {
    grade = "D";
    color = "orange-500";
    status = "High Refactor Risk";
  }

  return { score, grade, color, status };
}
