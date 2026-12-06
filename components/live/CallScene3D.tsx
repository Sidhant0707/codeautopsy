"use client";
// components/live/CallScene3D.tsx
// The 3D replay: file tiles grouped into zones (browser → network → server →
// data), function nodes that pop up above their file as they are called, and a
// light pulse travelling along each call. Loaded with next/dynamic (no SSR).
//
// Labels are plain DOM elements in one overlay, positioned every frame from
// their 3D anchor (cheaper than a React root per label, and lets overlapping
// labels give way to more important ones).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { CameraControls, Edges, Grid, Line, RoundedBox } from "@react-three/drei";
import * as THREE from "three";
import type { SceneLayout, Vec3 } from "@/lib/live/layout";
import { TILE } from "@/lib/live/layout";
import type { PlayStep } from "@/lib/live/trace";
import type { LiveSpanKind } from "@/lib/live/types";

const ZONE_COLOR: Record<string, string> = {
  browser: "#8b5cf6",
  network: "#0ea5e9",
  server: "#14b8a6",
  data: "#f59e0b",
};
const KIND_COLOR: Record<LiveSpanKind, string> = {
  handler: "#f472b6",
  fn: "#a78bfa",
  method: "#a78bfa",
  hook: "#94a3b8",
  component: "#94a3b8",
  memo: "#94a3b8",
  effect: "#c4b5fd",
  callback: "#c4b5fd",
  route: "#2dd4bf",
  request: "#2dd4bf",
  fetch: "#38bdf8",
  db: "#fbbf24",
};
const EDGE_COLOR = { call: "#a78bfa", network: "#38bdf8", data: "#fbbf24" } as const;

/** Labels at or above this priority are never hidden by overlap. */
const PINNED = 90;

export interface CallScene3DProps {
  layout: SceneLayout;
  steps: PlayStep[];
  current: number;
  selected: number | null;
  onSelect: (index: number) => void;
  follow: boolean;
  onUserMove: () => void;
  recenterKey: number;
  /** Changes when a different interaction is shown (the camera then shows the whole scene). */
  sceneId: string;
}

interface SceneLabel {
  id: string;
  pos: Vec3;
  anchor: "center" | "left";
  /** Higher wins when labels overlap. */
  priority: number;
  /** Hidden when the camera is farther away than this. */
  maxDist?: number;
  content: ReactNode;
}

function tileSize(type: string): Vec3 {
  return type === "file" ? TILE : [TILE[0] * 0.62, TILE[1], TILE[2] * 0.8];
}

function curvePoints(from: Vec3, to: Vec3): THREE.Vector3[] {
  const a = new THREE.Vector3(...from);
  const b = new THREE.Vector3(...to);
  const dist = a.distanceTo(b);
  const mid = a.clone().lerp(b, 0.5);
  mid.y += 0.6 + Math.min(4, dist * 0.22);
  if (dist < 0.05) {
    // A function calling itself / a sibling at the same spot: draw a small loop.
    mid.x += 1;
    mid.y += 0.8;
  }
  return new THREE.QuadraticBezierCurve3(a, mid, b).getPoints(36);
}

/**
 * Camera position and target that frame `points` as large as possible when
 * looking along `-dir`: the distance is found by bisection, then the target is
 * shifted so the projected points sit in the middle of the view.
 */
function frameFit(fov: number, aspect: number, dir: THREE.Vector3, points: THREE.Vector3[], limit = 0.88) {
  const probe = new THREE.PerspectiveCamera(fov, aspect, 0.1, 2000);
  const target = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3());
  const v = new THREE.Vector3();
  const place = (d: number) => {
    probe.position.copy(target).addScaledVector(dir, d);
    probe.lookAt(target);
    probe.updateMatrixWorld();
  };
  const extent = () => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, behind = false;
    for (const p of points) {
      v.copy(p).project(probe);
      if (v.z >= 1) behind = true;
      x0 = Math.min(x0, v.x);
      x1 = Math.max(x1, v.x);
      y0 = Math.min(y0, v.y);
      y1 = Math.max(y1, v.y);
    }
    return { x0, x1, y0, y1, behind };
  };
  const fitDist = () => {
    let lo = 1;
    let hi = 600;
    for (let i = 0; i < 26; i++) {
      const mid = (lo + hi) / 2;
      place(mid);
      const e = extent();
      if (!e.behind && Math.max(-e.x0, e.x1, -e.y0, e.y1) <= limit) hi = mid;
      else lo = mid;
    }
    return hi;
  };
  let d = fitDist();
  for (let pass = 0; pass < 2; pass++) {
    place(d);
    const e = extent();
    const halfH = Math.tan(THREE.MathUtils.degToRad(fov / 2)) * d;
    const right = new THREE.Vector3().setFromMatrixColumn(probe.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(probe.matrixWorld, 1);
    target.addScaledVector(right, ((e.x0 + e.x1) / 2) * halfH * aspect).addScaledVector(up, ((e.y0 + e.y1) / 2) * halfH);
    d = fitDist();
  }
  place(d);
  return { position: probe.position.clone(), target };
}

/** The points the overview has to keep in view: tile footprints and their labels, nodes, the origin. */
function scenePoints(layout: SceneLayout): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (const n of layout.nodes) {
    const [w, , d] = tileSize(n.type);
    const [x, , z] = n.position;
    pts.push(new THREE.Vector3(x - w / 2, 0, z - d / 2), new THREE.Vector3(x + w / 2, 0, z - d / 2));
    pts.push(new THREE.Vector3(x - w / 2, 0, z + d / 2 + 0.8), new THREE.Vector3(x + w / 2, 0, z + d / 2 + 0.8));
  }
  for (const f of layout.fns) {
    const [x, y, z] = f.position;
    pts.push(new THREE.Vector3(x, y + 0.3, z), new THREE.Vector3(x + 2.4, y, z));
  }
  const [ox, oy, oz] = layout.origin.position;
  pts.push(new THREE.Vector3(ox - 1.6, oy, oz + 0.9), new THREE.Vector3(ox + 1.6, oy, oz + 0.9));
  return pts;
}

function LabelProjector({ labels, els }: { labels: SceneLabel[]; els: RefObject<Map<string, HTMLDivElement>> }) {
  const order = useMemo(() => [...labels].sort((a, b) => b.priority - a.priority), [labels]);
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    const map = els.current;
    if (!map) return;
    // Read every size first, then write, so the browser lays out once per frame.
    const boxes = order.map((l) => {
      const el = map.get(l.id);
      return el ? { el, w: el.offsetWidth, h: el.offsetHeight } : null;
    });
    const placed: Array<[number, number, number, number]> = [];
    order.forEach((l, i) => {
      const b = boxes[i];
      if (!b) return;
      v.set(l.pos[0], l.pos[1], l.pos[2]);
      const dist = camera.position.distanceTo(v);
      v.project(camera);
      const sx = (v.x * 0.5 + 0.5) * size.width;
      const sy = (-v.y * 0.5 + 0.5) * size.height;
      const x = Math.round(l.anchor === "center" ? sx - b.w / 2 : sx);
      const y = Math.round(sy - b.h / 2);
      let show =
        v.z > -1 && v.z < 1 && x < size.width && x + b.w > 0 && y < size.height && y + b.h > 0 && (l.maxDist === undefined || dist <= l.maxDist);
      if (show && l.priority < PINNED) {
        for (const r of placed) {
          if (x < r[2] && x + b.w > r[0] && y < r[3] && y + b.h > r[1]) {
            show = false;
            break;
          }
        }
      }
      if (show) placed.push([x - 3, y - 2, x + b.w + 3, y + b.h + 2]);
      b.el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      b.el.style.opacity = show ? "1" : "0";
    });
  });
  return null;
}

function Zones({ layout }: { layout: SceneLayout }) {
  return (
    <group>
      {layout.zones.map((z) => {
        const w = z.x1 - z.x0;
        const d = z.z1 - z.z0;
        const color = ZONE_COLOR[z.kind];
        return (
          <group key={z.key}>
            <mesh rotation={[-Math.PI / 2, 0, 0]} position={[z.x0 + w / 2, 0.001, z.z0 + d / 2]}>
              <planeGeometry args={[w, d]} />
              <meshBasicMaterial color={color} transparent opacity={0.07} depthWrite={false} />
            </mesh>
            <Line
              points={[
                [z.x0, 0.01, z.z0],
                [z.x1, 0.01, z.z0],
                [z.x1, 0.01, z.z1],
                [z.x0, 0.01, z.z1],
                [z.x0, 0.01, z.z0],
              ]}
              color={color}
              lineWidth={1}
              transparent
              opacity={0.35}
            />
          </group>
        );
      })}
    </group>
  );
}

function FileTiles({ layout, current, activeNode }: { layout: SceneLayout; current: number; activeNode: string | null }) {
  return (
    <group>
      {layout.nodes.map((n) => {
        const reached = n.firstStep <= current;
        const active = n.key === activeNode;
        const zoneKind = layout.zones.find((z) => z.key === n.zone)?.kind ?? "browser";
        const color = ZONE_COLOR[zoneKind];
        return (
          <group key={n.key} position={n.position}>
            <RoundedBox args={tileSize(n.type)} radius={0.06} smoothness={3}>
              <meshStandardMaterial
                color={active ? "#1c1830" : "#11111a"}
                emissive={color}
                emissiveIntensity={active ? 0.35 : reached ? 0.08 : 0.0}
                transparent
                opacity={reached ? 0.95 : 0.45}
              />
              <Edges color={color} threshold={15} transparent opacity={active ? 1 : reached ? 0.6 : 0.18} />
            </RoundedBox>
          </group>
        );
      })}
    </group>
  );
}

function FnNodes({
  layout,
  steps,
  current,
  selected,
  onSelect,
  onHover,
}: {
  layout: SceneLayout;
  steps: PlayStep[];
  current: number;
  selected: number | null;
  onSelect: (i: number) => void;
  onHover: (key: string | null) => void;
}) {
  const activeKey = current >= 0 ? layout.stepFn[current] : null;
  const selectedKey = selected !== null ? layout.stepFn[selected] : null;
  const group = useRef<THREE.Group>(null);
  const scales = useRef(new Map<string, number>());

  useFrame((state, delta) => {
    const g = group.current;
    if (!g) return;
    const t = state.clock.getElapsedTime();
    g.children.forEach((child) => {
      const key = child.userData.key as string;
      const target = child.userData.visible ? (key === activeKey ? 1.25 + Math.sin(t * 6) * 0.08 : 1) : 0.001;
      const now = scales.current.get(key) ?? 0.001;
      const next = THREE.MathUtils.damp(now, target, 10, delta);
      scales.current.set(key, next);
      child.scale.setScalar(next);
    });
  });

  return (
    <group ref={group}>
      {layout.fns.map((fn) => {
        const visible = fn.firstStep <= current;
        const color = KIND_COLOR[steps[fn.firstStep]?.span.kind ?? "fn"];
        const active = fn.key === activeKey;
        const isSelected = fn.key === selectedKey;
        return (
          <group key={fn.key} position={fn.position} userData={{ key: fn.key, visible }}>
            <mesh
              onClick={(e) => {
                e.stopPropagation();
                // Select the latest step that used this function and has been reached.
                for (let i = Math.min(current, steps.length - 1); i >= 0; i--) {
                  if (layout.stepFn[i] === fn.key) return onSelect(i);
                }
              }}
              onPointerOver={(e) => {
                e.stopPropagation();
                document.body.style.cursor = "pointer";
                onHover(fn.key);
              }}
              onPointerOut={() => {
                document.body.style.cursor = "";
                onHover(null);
              }}
            >
              <sphereGeometry args={[0.2, 24, 24]} />
              <meshStandardMaterial color={color} emissive={color} emissiveIntensity={active ? 1.6 : 0.55} />
            </mesh>
            {(active || isSelected) && (
              <mesh rotation={[-Math.PI / 2, 0, 0]}>
                <ringGeometry args={[0.3, 0.36, 32]} />
                <meshBasicMaterial color={isSelected ? "#ffffff" : color} transparent opacity={0.8} side={THREE.DoubleSide} />
              </mesh>
            )}
          </group>
        );
      })}
    </group>
  );
}

function CallEdges({ layout, current }: { layout: SceneLayout; current: number }) {
  const curves = useMemo(() => layout.edges.map((e) => curvePoints(e.from, e.to)), [layout]);
  const pulse = useRef<THREE.Mesh>(null);
  const activeLine = useRef<{ material: { dashOffset: number } } | null>(null);
  const startedAt = useRef(0);

  useEffect(() => {
    startedAt.current = performance.now();
  }, [current]);

  useFrame((_, delta) => {
    if (activeLine.current) activeLine.current.material.dashOffset -= delta * 2.2;
    const pts = current >= 0 ? curves[current] : null;
    if (!pulse.current || !pts) return;
    const p = Math.min(1, (performance.now() - startedAt.current) / 650);
    const eased = 1 - Math.pow(1 - p, 3);
    const idx = Math.min(pts.length - 1, Math.floor(eased * (pts.length - 1)));
    pulse.current.position.copy(pts[idx]);
    pulse.current.visible = p < 1;
  });

  const activeColor = current >= 0 ? EDGE_COLOR[layout.edges[current]?.kind ?? "call"] : EDGE_COLOR.call;
  return (
    <group>
      {layout.edges.map((e, i) => {
        if (i > current) return null;
        const active = i === current;
        return (
          <Line
            key={i}
            ref={active ? (activeLine as never) : undefined}
            points={curves[i]}
            color={EDGE_COLOR[e.kind]}
            lineWidth={active ? 2.6 : 1.2}
            transparent
            opacity={active ? 1 : 0.38}
            dashed={active}
            dashSize={0.35}
            gapSize={0.18}
          />
        );
      })}
      <mesh ref={pulse} visible={false}>
        <sphereGeometry args={[0.12, 16, 16]} />
        <meshBasicMaterial color={activeColor} />
      </mesh>
    </group>
  );
}

function Origin({ layout, active }: { layout: SceneLayout; active: boolean }) {
  const ring = useRef<THREE.Mesh>(null);
  useFrame((state) => {
    if (!ring.current) return;
    const t = (state.clock.getElapsedTime() % 1.6) / 1.6;
    ring.current.scale.setScalar(1 + t * 1.6);
    (ring.current.material as THREE.MeshBasicMaterial).opacity = (active ? 0.9 : 0.4) * (1 - t);
  });
  return (
    <group position={layout.origin.position}>
      <mesh rotation={[Math.PI, 0, 0]} position={[0, 0.25, 0]}>
        <coneGeometry args={[0.18, 0.45, 20]} />
        <meshStandardMaterial color="#f472b6" emissive="#f472b6" emissiveIntensity={0.9} />
      </mesh>
      <mesh ref={ring} rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]}>
        <ringGeometry args={[0.25, 0.3, 32]} />
        <meshBasicMaterial color="#f472b6" transparent opacity={0.6} side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

function CameraRig({
  layout,
  current,
  follow,
  onUserMove,
  recenterKey,
  sceneId,
}: {
  layout: SceneLayout;
  current: number;
  follow: boolean;
  onUserMove: () => void;
  recenterKey: number;
  sceneId: string;
}) {
  const controls = useRef<CameraControls>(null);
  const get = useThree((st) => st.get);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const fn = current >= 0 ? layout.fns.find((f) => f.key === layout.stepFn[current]) : null;
  const fnKey = fn?.key ?? null;
  const fnPos = fn?.position;

  // Overview of the whole scene when a new interaction loads or on "overview":
  // seen from the front and above, as close as the panel's shape allows.
  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    const { camera, size } = get();
    const fov = (camera as THREE.PerspectiveCamera).fov ?? 42;
    // From the front-left, so the left-to-right, front-to-back path climbs the view diagonally.
    const dir = new THREE.Vector3(-0.31, 0.74, 0.59).normalize();
    const { position: p, target: t } = frameFit(fov, size.width / Math.max(1, size.height), dir, scenePoints(layoutRef.current));
    void c.setLookAt(p.x, p.y, p.z, t.x, t.y, t.z, true);
  }, [sceneId, recenterKey, get]);

  useEffect(() => {
    const c = controls.current;
    if (!c || !follow || !fnPos) return;
    const [x, y, z] = fnPos;
    void c.setLookAt(x - 4, y + 6, z + 10, x + 1, y * 0.5, z, true);
    // fnPos changes identity on every rebuild; the key + step are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fnKey, current, follow]);

  return (
    <CameraControls
      ref={controls}
      makeDefault
      minDistance={3}
      maxDistance={90}
      maxPolarAngle={Math.PI / 2.1}
      smoothTime={0.45}
      onStart={(e) => {
        // Only real user input (mouse/touch) turns off following.
        if ((e as { type?: string } | undefined)?.type === "controlstart") onUserMove();
      }}
    />
  );
}

export default function CallScene3D(props: CallScene3DProps) {
  const { layout, steps, current, selected, onSelect, follow, onUserMove, recenterKey, sceneId } = props;
  const [hovered, setHovered] = useState<string | null>(null);
  const activeKey = current >= 0 ? layout.stepFn[current] : null;
  const selectedKey = selected !== null ? layout.stepFn[selected] : null;
  const activeNode = activeKey ? layout.fns.find((f) => f.key === activeKey)?.nodeKey ?? null : null;
  const { min, max } = layout.bounds;
  const center: Vec3 = [(min[0] + max[0]) / 2, 0, (min[2] + max[2]) / 2];

  const labels = useMemo<SceneLabel[]>(() => {
    // The call path that led to the current step keeps its labels.
    const path = new Set<string>();
    for (let i: number | null = current >= 0 ? current : null; i !== null && steps[i]; i = steps[i].parent) path.add(layout.stepFn[i]);

    const out: SceneLabel[] = [];
    for (const z of layout.zones) {
      out.push({
        id: `z:${z.key}`,
        pos: [z.x0 + 0.2, 0.02, z.z1 + 0.45],
        anchor: "left",
        priority: 20,
        content: (
          <div className="whitespace-nowrap font-mono text-[10px] uppercase tracking-[0.2em]" style={{ color: ZONE_COLOR[z.kind] }}>
            {z.label}
          </div>
        ),
      });
    }
    for (const n of layout.nodes) {
      const reached = n.firstStep <= current;
      const active = n.key === activeNode;
      out.push({
        id: `n:${n.key}`,
        pos: [n.position[0], 0.16, n.position[2] + tileSize(n.type)[2] / 2 + 0.05],
        anchor: "center",
        priority: active ? 70 : reached ? 50 : 30,
        content: (
          <div className={`whitespace-nowrap text-center ${reached ? "" : "opacity-40"}`}>
            <div className={`font-mono text-[11px] font-semibold ${active ? "text-white" : "text-slate-200"}`}>{n.label}</div>
            <div className="max-w-[180px] truncate font-mono text-[9px] text-slate-500">{n.sublabel}</div>
          </div>
        ),
      });
    }
    for (const fn of layout.fns) {
      if (fn.firstStep > current) continue;
      const active = fn.key === activeKey;
      const sel = fn.key === selectedKey;
      const onPath = path.has(fn.key);
      const hover = fn.key === hovered;
      const important = active || sel || onPath || hover;
      out.push({
        id: `f:${fn.key}`,
        pos: [fn.position[0] + 0.32, fn.position[1], fn.position[2]],
        anchor: "left",
        priority: active ? 100 : hover ? 97 : sel ? 95 : onPath ? 80 : 40,
        maxDist: important ? undefined : 16,
        content: (
          <div
            className={`whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[11px] ${
              active ? "bg-white/15 text-white ring-1 ring-white/30" : onPath || sel || hover ? "bg-black/70 text-slate-100" : "bg-black/50 text-slate-400"
            }`}
          >
            {fn.label}
          </div>
        ),
      });
    }
    const [ox, oy, oz] = layout.origin.position;
    out.push({
      id: "origin",
      pos: [ox, oy - 0.35, oz + 0.6],
      anchor: "center",
      priority: PINNED,
      content: (
        <div className="whitespace-nowrap rounded-md border border-pink-400/30 bg-black/70 px-2 py-1 text-center">
          <div className="font-mono text-[11px] text-pink-200">{layout.origin.label}</div>
          {layout.origin.src && <div className="font-mono text-[9px] text-slate-400">{layout.origin.src}</div>}
        </div>
      ),
    });
    return out;
  }, [layout, steps, current, activeKey, selectedKey, activeNode, hovered]);

  const els = useRef(new Map<string, HTMLDivElement>());
  const refFor = useCallback(
    (id: string) => (el: HTMLDivElement | null) => {
      if (el) els.current.set(id, el);
      else els.current.delete(id);
    },
    [],
  );

  return (
    <div className="relative h-full w-full">
      <Canvas dpr={[1, 1.75]} camera={{ position: [center[0], 14, center[2] + 18], fov: 42, near: 0.1, far: 500 }}>
        <color attach="background" args={["#07070c"]} />
        <fog attach="fog" args={["#07070c", 40, 120]} />
        <ambientLight intensity={0.55} />
        <directionalLight position={[10, 18, 12]} intensity={0.9} />
        <pointLight position={[center[0], 8, center[2]]} intensity={0.6} color="#8b5cf6" />
        <Grid
          position={[center[0], -0.02, center[2]]}
          args={[240, 240]}
          cellSize={1}
          cellThickness={0.5}
          cellColor="#14141f"
          sectionSize={5}
          sectionThickness={0.9}
          sectionColor="#23233b"
          fadeDistance={85}
          fadeStrength={1.4}
          infiniteGrid
        />
        <Zones layout={layout} />
        <FileTiles layout={layout} current={current} activeNode={activeNode} />
        <Origin layout={layout} active={current < 0} />
        <CallEdges layout={layout} current={current} />
        <FnNodes layout={layout} steps={steps} current={current} selected={selected} onSelect={onSelect} onHover={setHovered} />
        <CameraRig layout={layout} current={current} follow={follow} onUserMove={onUserMove} recenterKey={recenterKey} sceneId={sceneId} />
        <LabelProjector labels={labels} els={els} />
      </Canvas>
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        {labels.map((l) => (
          <div
            key={l.id}
            ref={refFor(l.id)}
            className="absolute left-0 top-0 transition-opacity duration-150"
            style={{ opacity: 0, zIndex: l.priority, willChange: "transform" }}
          >
            {l.content}
          </div>
        ))}
      </div>
    </div>
  );
}
