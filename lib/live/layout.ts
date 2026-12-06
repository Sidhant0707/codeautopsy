// lib/live/layout.ts
// Places an interaction's call tree in 3D: zones left to right (browser →
// network → server → data), one tile per file inside each zone, function nodes
// stacked above their file, and an arc for every call.

import type { LiveInteraction, LiveSpan } from "./types";
import type { PlayStep } from "./trace";
import { displayName, shortPath } from "./trace";

export type Vec3 = [number, number, number];
export type ZoneKind = "browser" | "network" | "server" | "data";
export type NodeType = "file" | "network" | "entry" | "database" | "external";

export interface SceneNode {
  key: string;
  type: NodeType;
  zone: string;
  label: string;
  sublabel: string;
  file?: string;
  position: Vec3;
  firstStep: number;
}

export interface SceneFn {
  key: string;
  nodeKey: string;
  label: string;
  position: Vec3;
  firstStep: number;
}

export interface SceneEdge {
  step: number;
  from: Vec3;
  to: Vec3;
  kind: "call" | "network" | "data";
}

export interface SceneZone {
  key: string;
  kind: ZoneKind;
  label: string;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export interface SceneLayout {
  nodes: SceneNode[];
  fns: SceneFn[];
  /** fn key for every step (same index as the steps array). */
  stepFn: string[];
  edges: SceneEdge[];
  zones: SceneZone[];
  origin: { position: Vec3; label: string; src: string | null };
  bounds: { min: Vec3; max: Vec3 };
}

export const TILE: Vec3 = [3.4, 0.2, 2.0];
const COL_W = 4.8;
const ROW_D = 3.3;
const ZONE_GAP = 2.6;
const SLOT_H = 0.62;
/** Each zone after the first sits this much further back, so the path reads as a diagonal. */
const ZONE_STEP_Z = 5;

function basename(p: string) {
  const parts = p.split("/");
  return parts[parts.length - 1] || p;
}
function dirname(p: string) {
  const parts = p.split("/");
  parts.pop();
  return parts.join("/");
}

interface NodeInfo {
  key: string;
  type: NodeType;
  zone: string;
  zoneKind: ZoneKind;
  label: string;
  sublabel: string;
  file?: string;
}

function nodeFor(sp: LiveSpan): NodeInfo {
  const svc = sp.service || "server";
  if (sp.kind === "fetch" && sp.side === "browser") {
    const label = `${sp.http?.method || "GET"} ${shortPath(sp.http?.path || "")}`;
    return { key: "net:" + label, type: "network", zone: "network", zoneKind: "network", label: sp.http?.action ? "Server action" : label, sublabel: sp.http?.same === false ? sp.http?.host || "other origin" : "HTTP request" };
  }
  if (sp.kind === "request") {
    const label = `${sp.http?.method || ""} ${shortPath(sp.http?.path || "")}`.trim();
    return { key: `entry:${svc}:${label}`, type: "entry", zone: "server:" + svc, zoneKind: "server", label, sublabel: `${svc} server` };
  }
  if (sp.kind === "db") {
    const sys = sp.db?.system || "database";
    return { key: "db:" + sys, type: "database", zone: "data", zoneKind: "data", label: sys.charAt(0).toUpperCase() + sys.slice(1), sublabel: "database" };
  }
  if (sp.kind === "fetch" && sp.side === "server") {
    const host = sp.http?.host || "external";
    return { key: "ext:" + host, type: "external", zone: "data", zoneKind: "data", label: host, sublabel: "external API" };
  }
  const file = sp.file || "(unknown file)";
  const zone = sp.side === "browser" ? "browser" : "server:" + svc;
  return {
    key: `${zone}:${file}`,
    type: "file",
    zone,
    zoneKind: sp.side === "browser" ? "browser" : "server",
    label: basename(file),
    sublabel: dirname(file) || "/",
    file,
  };
}

function zRow(row: number) {
  if (row === 0) return 0;
  const k = Math.ceil(row / 2);
  return row % 2 === 1 ? -k * ROW_D : k * ROW_D;
}

export function layoutScene(steps: PlayStep[], it: LiveInteraction): SceneLayout {
  const infos = steps.map((s) => nodeFor(s.span));
  // Hops: how many file changes from where the call entered this zone.
  const hops: number[] = [];
  steps.forEach((s, i) => {
    const p = s.parent;
    if (p === null || infos[p].zone !== infos[i].zone) hops[i] = 0;
    else hops[i] = hops[p] + (infos[p].key !== infos[i].key ? 1 : 0);
  });

  // Zones in order of first use, browser first, data last.
  const zoneOrder: string[] = [];
  const zoneKinds = new Map<string, ZoneKind>();
  infos.forEach((n) => {
    if (!zoneOrder.includes(n.zone)) zoneOrder.push(n.zone);
    zoneKinds.set(n.zone, n.zoneKind);
  });
  const rank: Record<ZoneKind, number> = { browser: 0, network: 1, server: 2, data: 3 };
  zoneOrder.sort((a, b) => rank[zoneKinds.get(a)!] - rank[zoneKinds.get(b)!] || zoneOrder.indexOf(a) - zoneOrder.indexOf(b));

  // Columns and rows per node.
  const nodeCol = new Map<string, number>();
  const nodeInfo = new Map<string, NodeInfo>();
  const nodeFirst = new Map<string, number>();
  infos.forEach((n, i) => {
    nodeInfo.set(n.key, n);
    if (!nodeFirst.has(n.key)) nodeFirst.set(n.key, i);
    const col = n.zoneKind === "network" || n.zoneKind === "data" ? 0 : hops[i];
    nodeCol.set(n.key, Math.min(nodeCol.get(n.key) ?? Infinity, col));
  });

  const nodes: SceneNode[] = [];
  const zones: SceneZone[] = [];
  let x = 0;
  let zShift = 0;
  for (const zone of zoneOrder) {
    const kind = zoneKinds.get(zone)!;
    const keys = [...nodeInfo.keys()].filter((k) => nodeInfo.get(k)!.zone === zone).sort((a, b) => nodeFirst.get(a)! - nodeFirst.get(b)!);
    const cols = new Map<number, string[]>();
    for (const k of keys) {
      const c = nodeCol.get(k)!;
      if (!cols.has(c)) cols.set(c, []);
      cols.get(c)!.push(k);
    }
    const colIds = [...cols.keys()].sort((a, b) => a - b);
    const width = kind === "network" ? TILE[0] * 0.7 : TILE[0];
    let z0 = Infinity;
    let z1 = -Infinity;
    colIds.forEach((c, ci) => {
      cols.get(c)!.forEach((k, row) => {
        const info = nodeInfo.get(k)!;
        const px = x + ci * COL_W + width / 2;
        const pz = zRow(row) + zShift;
        z0 = Math.min(z0, pz - TILE[2] / 2);
        z1 = Math.max(z1, pz + TILE[2] / 2);
        nodes.push({ key: k, type: info.type, zone, label: info.label, sublabel: info.sublabel, file: info.file, position: [px, 0, pz], firstStep: nodeFirst.get(k)! });
      });
    });
    const x1 = x + (colIds.length - 1) * COL_W + width;
    const label =
      kind === "browser" ? "Browser" : kind === "network" ? "Network" : kind === "data" ? "Data & external" : `Server · ${zone.slice("server:".length)}`;
    zones.push({ key: zone, kind, label, x0: x - 0.8, x1: x1 + 0.8, z0: z0 - 1.2, z1: z1 + 1.2 });
    x = x1 + ZONE_GAP + (kind === "browser" || kind === "server" ? 0.6 : 0);
    zShift -= ZONE_STEP_Z;
  }

  // Function nodes: one per (node, function name), stacked above the tile.
  const nodePos = new Map(nodes.map((n) => [n.key, n.position] as const));
  const fnSlots = new Map<string, number>();
  const fns: SceneFn[] = [];
  const fnIndex = new Map<string, SceneFn>();
  const stepFn: string[] = [];
  steps.forEach((s, i) => {
    const info = infos[i];
    const fnName = info.type === "file" ? s.span.name : info.label;
    const key = `${info.key}#${fnName}`;
    const label = info.type === "file" ? displayName(s.span) : info.label;
    if (!fnIndex.has(key)) {
      const slot = fnSlots.get(info.key) ?? 0;
      fnSlots.set(info.key, slot + 1);
      const base = nodePos.get(info.key)!;
      const level = Math.min(slot, 9);
      const fn: SceneFn = {
        key,
        nodeKey: info.key,
        label,
        position: [base[0] + (slot > 9 ? 0.9 : 0), 0.85 + level * SLOT_H, base[2]],
        firstStep: i,
      };
      fns.push(fn);
      fnIndex.set(key, fn);
    }
    stepFn.push(key);
  });

  const originPos: Vec3 = [-4.2, 0.95, 0];
  const edges: SceneEdge[] = steps.map((s, i) => {
    const to = fnIndex.get(stepFn[i])!.position;
    const from = s.parent === null ? originPos : fnIndex.get(stepFn[s.parent])!.position;
    const kind: SceneEdge["kind"] =
      s.span.kind === "db" || (s.span.kind === "fetch" && s.span.side === "server")
        ? "data"
        : s.span.kind === "fetch" || s.span.kind === "request"
          ? "network"
          : "call";
    return { step: i, from, to, kind };
  });

  const all = [originPos, ...nodes.map((n) => n.position), ...fns.map((f) => f.position)];
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of all) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[k]);
      max[k] = Math.max(max[k], p[k]);
    }
  }

  const t = it.target;
  const originLabel =
    it.type === "load"
      ? "Page load"
      : it.type === "server"
        ? "Incoming request"
        : `${it.type === "input" ? "Typing" : it.type === "key" ? "Enter" : it.type === "submit" ? "Submit" : "Click"} <${t.tag}>${t.text ? " " + t.text : ""}`;

  return {
    nodes,
    fns,
    stepFn,
    edges,
    zones,
    origin: { position: originPos, label: originLabel, src: t.src ?? null },
    bounds: { min, max },
  };
}
