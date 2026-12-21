"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { CameraControls, ContactShadows, Environment, Lightformer } from "@react-three/drei";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { DecalGeometry } from "three/examples/jsm/geometries/DecalGeometry.js";
import type { Surface } from "@sawwa/design";
import { drawSurface, loadImages, type ImageCache } from "./paint";
import {
  BOTTLE, CAP, GARMENT_SPECS, MUG, TOTE, bottleGeometries, buttonPositions, capGeometries, drawstringGeometries, fabricNormalMap, hoodGeometry,
  isGarment, kind3dFor, mugGeometries, neckBandGeometry, poloCollarGeometry, sleeveFrame, sleeveGeometry, toteGeometries, torsoGeometry, type Kind3D,
} from "./shapes";
import { hasWebGL } from "./support";

/**
 * Realistic 3D studio (all products). Models are built in code from real dimensions (shapes.ts), lit like a photo
 * studio (soft boxes, contact shadow, physically based fabric / ceramic / steel), and the customer's design is projected
 * onto the surface (decals follow folds and curvature) or wrapped around mugs and bottles. Free 360° rotation, preset
 * views, auto-rotation; editing a zone turns the product towards it. Colours change instantly.
 */
export interface Realistic3DProps {
  slug: string;
  colorHex: string;
  surfaces: Surface[];
  zones: { key: string; label: string; maxWidthMm: number; maxHeightMm: number }[];
  imageUrls: Record<string, string>;
  activeZone: string;
  onContextLost?: () => void;
}

const M = 1 / 1000;
type Zone = Realistic3DProps["zones"][number];

/** The zone's print as a transparent canvas (ink only), with a dashed frame while it is being edited and empty. */
function paintZone(zone: Zone, surface: Surface | undefined, images: ImageCache, fontEl: Element, showFrame: boolean, base?: string) {
  const ppm = Math.min(5, 2400 / Math.max(zone.maxWidthMm, zone.maxHeightMm));
  const c = document.createElement("canvas");
  c.width = Math.max(2, Math.round(zone.maxWidthMm * ppm));
  c.height = Math.max(2, Math.round(zone.maxHeightMm * ppm));
  const ctx = c.getContext("2d")!;
  if (base) { ctx.fillStyle = base; ctx.fillRect(0, 0, c.width, c.height); }
  ctx.scale(ppm, ppm);
  if (surface) drawSurface(ctx, surface, { x: 0, y: 0, w: zone.maxWidthMm, h: zone.maxHeightMm }, images, fontEl);
  if (showFrame) {
    ctx.setLineDash([4, 3]); ctx.lineWidth = 0.8; ctx.strokeStyle = "rgba(181,86,42,0.75)";
    ctx.strokeRect(0.6, 0.6, zone.maxWidthMm - 1.2, zone.maxHeightMm - 1.2);
  }
  return c;
}

function canvasTexture(c: HTMLCanvasElement) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Where a zone sits on a model: the ray that finds its centre on the surface, and which way is "up" for the print. */
interface Anchor { part: string; origin: THREE.Vector3; dir: THREE.Vector3; up: THREE.Vector3; depth: number }

function anchorFor(kind: Kind3D, key: string, w: number, h: number): Anchor | null {
  const up = new THREE.Vector3(0, 1, 0);
  if (isGarment(kind)) {
    const s = GARMENT_SPECS[kind];
    if (key === "back_center" || /back|dos/.test(key)) {
      const cy = s.dropBack + (s.collar === "hood" ? 205 : 75) + h / 2;
      return { part: "torso", origin: new THREE.Vector3(0, -cy, -1500), dir: new THREE.Vector3(0, 0, 1), up, depth: 90 };
    }
    if (/sleeve|manche/.test(key)) {
      const side: 1 | -1 = /right|droite/.test(key) ? -1 : 1; // left sleeve = wearer's left = viewer's right (+x)
      const f = sleeveFrame(s, side);
      const along = Math.min(s.sleeveLen * 0.55, 40 + h / 2);
      const centre = f.start.clone().addScaledVector(f.dir, along);
      return { part: side === 1 ? "sleeveL" : "sleeveR", origin: centre.clone().addScaledVector(f.out, 600), dir: f.out.clone().negate(), up: f.dir.clone().negate(), depth: 60 };
    }
    const chest = /chest|coeur|poitrine/.test(key);
    const cx = chest ? 108 : 0;
    const cy = s.dropFront + (chest ? 52 : 68) + h / 2;
    return { part: "torso", origin: new THREE.Vector3(cx, -cy, 1500), dir: new THREE.Vector3(0, 0, -1), up, depth: 90 };
  }
  if (kind === "tote") {
    const back = /back|dos/.test(key);
    const cy = TOTE.h - 60 - h / 2;
    return { part: back ? "back" : "front", origin: new THREE.Vector3(0, cy, back ? -800 : 800), dir: new THREE.Vector3(0, 0, back ? 1 : -1), up, depth: 80 };
  }
  if (kind === "cap") return { part: "crown", origin: new THREE.Vector3(0, 42, 800), dir: new THREE.Vector3(0, 0, -1), up, depth: 70 };
  return null;
}

function decalFor(source: THREE.Mesh, a: Anchor, w: number, h: number) {
  // work in the model's own millimetre space: a standalone mesh has an identity world matrix
  const mesh = new THREE.Mesh(source.geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.updateMatrixWorld(true);
  const hit = new THREE.Raycaster(a.origin, a.dir.clone().normalize()).intersectObject(mesh, false)[0];
  if (!hit || !hit.face) return null;
  const n = hit.face.normal.clone();
  if (n.dot(a.dir) > 0) n.negate();
  const o = new THREE.Object3D();
  o.position.copy(hit.point);
  o.up.copy(a.up);
  o.lookAt(hit.point.clone().add(n));
  return new DecalGeometry(mesh, hit.point, o.rotation, new THREE.Vector3(w, h, a.depth));
}

function useFabric(kind: "knit" | "weave" | "twill") {
  return useMemo(() => fabricNormalMap(kind), [kind]);
}

// ───────────────────────────── models ─────────────────────────────

interface ModelProps { kind: Kind3D; color: string; prints: { zone: Zone; texture: THREE.Texture }[] }

function PrintDecals({ meshes, kind, prints }: { meshes: Record<string, THREE.Mesh | null>; kind: Kind3D; prints: ModelProps["prints"] }) {
  const [decals, setDecals] = useState<{ key: string; geo: THREE.BufferGeometry; tex: THREE.Texture }[]>([]);
  useEffect(() => {
    const out: { key: string; geo: THREE.BufferGeometry; tex: THREE.Texture }[] = [];
    for (const p of prints) {
      const a = anchorFor(kind, p.zone.key, p.zone.maxWidthMm, p.zone.maxHeightMm);
      const mesh = a && meshes[a.part];
      if (!a || !mesh) continue;
      const geo = decalFor(mesh, a, p.zone.maxWidthMm, p.zone.maxHeightMm);
      if (geo) out.push({ key: p.zone.key, geo, tex: p.texture });
    }
    setDecals(out);
    return () => { for (const d of out) d.geo.dispose(); };
  }, [meshes, kind, prints]);
  return (
    <>
      {decals.map((d) => (
        <mesh key={d.key} geometry={d.geo} renderOrder={2}>
          <meshStandardMaterial map={d.tex} transparent roughness={0.72} metalness={0} polygonOffset polygonOffsetFactor={-6} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      ))}
    </>
  );
}

function GarmentModel({ kind, color, prints }: ModelProps & { kind: "tee" | "polo" | "sweat" | "hoodie" }) {
  const s = GARMENT_SPECS[kind];
  const geo = useMemo(() => ({
    torso: torsoGeometry(s),
    sleeveL: sleeveGeometry(s, 1),
    sleeveR: sleeveGeometry(s, -1),
    neck: s.collar === "crew" ? neckBandGeometry(s) : null,
    collar: s.collar === "polo" ? poloCollarGeometry(s) : null,
    hood: s.collar === "hood" ? hoodGeometry(s) : null,
    strings: s.collar === "hood" ? drawstringGeometries(s) : [],
  }), [s]);
  useEffect(() => () => { for (const g of [geo.torso, geo.sleeveL, geo.sleeveR, geo.neck, geo.collar, geo.hood, ...geo.strings]) g?.dispose(); }, [geo]);
  const mat = useMemo(() => new THREE.MeshPhysicalMaterial({ roughness: 0.92, sheen: 1, sheenRoughness: 0.7, side: THREE.DoubleSide }), []);
  const invalidate = useThree((st) => st.invalidate);
  useEffect(() => {
    mat.color.set(color);
    mat.sheenColor.set(color).lerp(new THREE.Color("#ffffff"), 0.3);
    invalidate();
  }, [mat, color, invalidate]);
  const torso = useRef<THREE.Mesh>(null), sl = useRef<THREE.Mesh>(null), sr = useRef<THREE.Mesh>(null);
  const [meshes, setMeshes] = useState<Record<string, THREE.Mesh | null>>({});
  useEffect(() => { setMeshes({ torso: torso.current, sleeveL: sl.current, sleeveR: sr.current }); }, [geo]);
  return (
    <group position={[0, s.length, 0]}>
      <mesh ref={torso} geometry={geo.torso} material={mat} castShadow receiveShadow />
      <mesh ref={sl} geometry={geo.sleeveL} material={mat} castShadow receiveShadow />
      <mesh ref={sr} geometry={geo.sleeveR} material={mat} castShadow receiveShadow />
      {geo.neck && <mesh geometry={geo.neck} material={mat} castShadow />}
      {geo.collar && <mesh geometry={geo.collar} material={mat} castShadow />}
      {geo.hood && <mesh geometry={geo.hood} material={mat} castShadow />}
      {geo.strings.map((g, i) => <mesh key={i} geometry={g} material={mat} castShadow />)}
      {s.collar === "polo" && buttonPositions(s).map((p, i) => (
        <mesh key={i} position={p} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[5, 5, 2.4, 24]} />
          <meshPhysicalMaterial color={color} roughness={0.25} clearcoat={1} />
        </mesh>
      ))}
      <PrintDecals meshes={meshes} kind={kind} prints={prints} />
    </group>
  );
}

function ToteModel({ color, prints }: ModelProps) {
  const geo = useMemo(() => toteGeometries(), []);
  useEffect(() => () => { for (const g of Object.values(geo)) g.dispose(); }, [geo]);
  const weave = useFabric("weave");
  const mat = useMemo(() => new THREE.MeshPhysicalMaterial({ roughness: 0.96, sheen: 0.4, sheenRoughness: 0.9, normalMap: weave, normalScale: new THREE.Vector2(0.5, 0.5), side: THREE.DoubleSide }), [weave]);
  useEffect(() => { mat.color.set(color); }, [mat, color]);
  const front = useRef<THREE.Mesh>(null), back = useRef<THREE.Mesh>(null);
  const [meshes, setMeshes] = useState<Record<string, THREE.Mesh | null>>({});
  useEffect(() => { setMeshes({ front: front.current, back: back.current }); }, [geo]);
  return (
    <group position={[0, 0, 0]}>
      <mesh ref={front} geometry={geo.front} material={mat} castShadow receiveShadow />
      <mesh ref={back} geometry={geo.back} material={mat} castShadow receiveShadow />
      <mesh geometry={geo.strapFront} material={mat} castShadow />
      <mesh geometry={geo.strapBack} material={mat} castShadow />
      <PrintDecals meshes={meshes} kind="tote" prints={prints} />
    </group>
  );
}

function CapModel({ color, prints }: ModelProps) {
  const geo = useMemo(() => capGeometries(), []);
  useEffect(() => () => { for (const g of [geo.crown, geo.visor, geo.button, geo.band, ...geo.seams]) g.dispose(); }, [geo]);
  const twill = useFabric("twill");
  const mat = useMemo(() => new THREE.MeshPhysicalMaterial({ roughness: 0.88, sheen: 0.6, sheenRoughness: 0.8, normalMap: twill, normalScale: new THREE.Vector2(0.3, 0.3), side: THREE.DoubleSide }), [twill]);
  const seamMat = useMemo(() => new THREE.MeshStandardMaterial({ roughness: 0.9 }), []);
  useEffect(() => { mat.color.set(color); seamMat.color.set(color).multiplyScalar(0.82); }, [mat, seamMat, color]);
  const crown = useRef<THREE.Mesh>(null);
  const [meshes, setMeshes] = useState<Record<string, THREE.Mesh | null>>({});
  useEffect(() => { setMeshes({ crown: crown.current }); }, [geo]);
  return (
    <group>
      <mesh ref={crown} geometry={geo.crown} material={mat} castShadow receiveShadow />
      <mesh geometry={geo.visor} material={mat} castShadow receiveShadow />
      <mesh geometry={geo.button} material={mat} castShadow />
      <mesh geometry={geo.band} material={seamMat} />
      {geo.seams.map((g, i) => <mesh key={i} geometry={g} material={seamMat} />)}
      <PrintDecals meshes={meshes} kind="cap" prints={prints} />
    </group>
  );
}

function MugModel({ color, band }: { color: string; band: THREE.Texture | null }) {
  const geo = useMemo(() => mugGeometries(), []);
  useEffect(() => () => { for (const g of Object.values(geo)) g.dispose(); }, [geo]);
  const ceramic = { roughness: 0.14, clearcoat: 1, clearcoatRoughness: 0.08 } as const;
  return (
    <group>
      <mesh geometry={geo.body} castShadow receiveShadow>
        <meshPhysicalMaterial key={band ? band.uuid : "none"} color="#ffffff" map={band} {...ceramic} />
      </mesh>
      <mesh geometry={geo.base} castShadow receiveShadow><meshPhysicalMaterial color={color} {...ceramic} side={THREE.DoubleSide} /></mesh>
      <mesh geometry={geo.lip} castShadow receiveShadow><meshPhysicalMaterial color={color} {...ceramic} side={THREE.DoubleSide} /></mesh>
      <mesh geometry={geo.handle} castShadow receiveShadow><meshPhysicalMaterial color={color} {...ceramic} /></mesh>
    </group>
  );
}

function BottleModel({ color, band }: { color: string; band: THREE.Texture | null }) {
  const geo = useMemo(() => bottleGeometries(), []);
  useEffect(() => () => { for (const g of Object.values(geo)) g.dispose(); }, [geo]);
  return (
    <group>
      <mesh geometry={geo.body} castShadow receiveShadow><meshPhysicalMaterial color={color} metalness={0.85} roughness={0.3} clearcoat={0.6} /></mesh>
      {band && <mesh geometry={geo.band}><meshStandardMaterial map={band} transparent roughness={0.55} metalness={0} polygonOffset polygonOffsetFactor={-2} /></mesh>}
      <mesh geometry={geo.cap} castShadow><meshPhysicalMaterial color="#1c1c1c" roughness={0.5} /></mesh>
    </group>
  );
}

// ───────────────────────────── scene ─────────────────────────────

const FRAMING: Record<Kind3D, { size: number; floor: number; target: number }> = {
  tee: { size: 0.95, floor: 0, target: 0.37 },
  polo: { size: 0.95, floor: 0, target: 0.38 },
  sweat: { size: 1.05, floor: 0, target: 0.35 },
  hoodie: { size: 1.08, floor: 0, target: 0.37 },
  tote: { size: 0.95, floor: 0, target: 0.33 },
  cap: { size: 0.32, floor: -0.002, target: 0.045 },
  mug: { size: 0.24, floor: 0, target: 0.05 },
  bottle: { size: 0.4, floor: 0, target: 0.13 },
};

export type View3D = "face" | "gauche" | "dos" | "droite" | "trois-quarts" | "dessus";
const AZIMUTH: Record<View3D, number> = { face: 0, "trois-quarts": Math.PI / 4, gauche: Math.PI / 2, dos: Math.PI, droite: -Math.PI / 2, dessus: 0 };

function viewForZone(kind: Kind3D, key: string): View3D {
  if (/back|dos/.test(key)) return "dos";
  if (/sleeve|manche/.test(key)) return /right|droite/.test(key) ? "droite" : "gauche";
  void kind;
  return "face";
}

function Scene({ props, kind, controls, spin }: { props: Realistic3DProps; kind: Kind3D; controls: React.RefObject<CameraControls | null>; spin: boolean }) {
  const f = FRAMING[kind];
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  const images = useMemo<ImageCache>(() => new Map(), []);
  const [prints, setPrints] = useState<{ zone: Zone; texture: THREE.Texture }[]>([]);
  const [band, setBand] = useState<THREE.Texture | null>(null);

  useEffect(() => {
    const lost = (e: Event) => { e.preventDefault(); props.onContextLost?.(); };
    gl.domElement.addEventListener("webglcontextlost", lost);
    return () => gl.domElement.removeEventListener("webglcontextlost", lost);
  }, [gl, props]);

  // Paint the prints (debounced): images and fonts first, so text and logos are right on the first frame.
  useEffect(() => {
    let alive = true;
    const made: THREE.Texture[] = [];
    const t = setTimeout(async () => {
      await loadImages(props.imageUrls, images);
      await document.fonts?.ready;
      if (!alive) return;
      if (kind === "mug" || kind === "bottle") {
        const circ = 2 * Math.PI * (kind === "mug" ? MUG.r : BOTTLE.r);
        const h = kind === "mug" ? MUG.printH : BOTTLE.printH;
        const ppm = 6;
        const c = document.createElement("canvas");
        c.width = Math.round(circ * ppm); c.height = Math.round(h * ppm);
        const ctx = c.getContext("2d")!;
        if (kind === "mug") { ctx.fillStyle = props.colorHex; ctx.fillRect(0, 0, c.width, c.height); }
        for (const z of props.zones) {
          const s = props.surfaces.find((x) => x.zoneKey === z.key);
          const show = z.key === props.activeZone && (!s || s.layers.length === 0);
          if (!s?.layers.length && !show) continue;
          const zc = paintZone(z, s, images, gl.domElement, show);
          const zw = Math.min(z.maxWidthMm, circ) * ppm, zh = Math.min(z.maxHeightMm, h) * ppm;
          ctx.drawImage(zc, (c.width - zw) / 2, (c.height - zh) / 2, zw, zh);
        }
        const tex = canvasTexture(c);
        made.push(tex);
        setBand(tex);
      } else {
        const out: { zone: Zone; texture: THREE.Texture }[] = [];
        for (const z of props.zones) {
          const s = props.surfaces.find((x) => x.zoneKey === z.key);
          const show = z.key === props.activeZone && (!s || s.layers.length === 0);
          if (!s?.layers.length && !show) continue;
          const tex = canvasTexture(paintZone(z, s, images, gl.domElement, show));
          made.push(tex);
          out.push({ zone: z, texture: tex });
        }
        setPrints(out);
      }
      invalidate();
    }, 60);
    return () => { alive = false; clearTimeout(t); setTimeout(() => { for (const m of made) m.dispose(); }, 500); };
  }, [props.surfaces, props.zones, props.imageUrls, props.activeZone, props.colorHex, kind, images, gl, invalidate]);

  const polar = kind === "cap" || kind === "mug" ? Math.PI / 2.6 : Math.PI / 2.15;
  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    c.setLookAt(0, f.target + f.size * 0.08, f.size * 1.9, 0, f.target, 0, false);
    c.rotateTo(0, polar, false);
  }, [f, controls, polar]);
  useEffect(() => {
    const v = viewForZone(kind, props.activeZone);
    controls.current?.rotateTo(AZIMUTH[v], polar, true);
  }, [props.activeZone, kind, controls, polar]);
  useFrame((_, dt) => { if (spin) controls.current?.rotate(dt * 0.55, 0, false); });

  const color = props.colorHex;
  return (
    <>
      <Environment resolution={256} frames={1}>
        <Lightformer form="rect" intensity={2.4} position={[0, 4, 1.5]} rotation-x={Math.PI / 2} scale={[6, 3, 1]} />
        <Lightformer form="rect" intensity={1.6} position={[3, 1.6, 2.5]} rotation-y={-Math.PI / 4} scale={[2.5, 2, 1]} />
        <Lightformer form="rect" intensity={0.9} position={[-3.5, 1.2, 1]} rotation-y={Math.PI / 2.5} scale={[2.5, 2, 1]} />
        <Lightformer form="rect" intensity={1.2} position={[0, 1.5, -3.5]} rotation-y={Math.PI} scale={[4, 2, 1]} />
        <Lightformer form="ring" intensity={0.6} position={[0, -2, 0]} scale={2} color="#f2e9d8" />
      </Environment>
      <directionalLight position={[1.4, 2.6, 2]} intensity={0.9} castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004} shadow-normalBias={0.02} />
      <ambientLight intensity={0.15} />
      <group scale={M}>
        {isGarment(kind) && <GarmentModel kind={kind} color={color} prints={prints} />}
        {kind === "tote" && <ToteModel kind={kind} color={color} prints={prints} />}
        {kind === "cap" && <CapModel kind={kind} color={color} prints={prints} />}
        {kind === "mug" && <MugModel color={color} band={band} />}
        {kind === "bottle" && <BottleModel color={color} band={band} />}
      </group>
      <ContactShadows position={[0, f.floor, 0]} opacity={0.5} scale={f.size * 2.2} blur={2.6} far={f.size} resolution={512} frames={1} color="#3d2a1e" />
      <CameraControls ref={controls} minDistance={f.size * 0.5} maxDistance={f.size * 4} smoothTime={0.4} />
    </>
  );
}

export default function Realistic3D(props: Realistic3DProps) {
  const kind = kind3dFor(props.slug);
  const controls = useRef<CameraControls | null>(null);
  const [supported] = useState(hasWebGL);
  const [spin, setSpin] = useState(false);
  const garment = isGarment(kind);
  const turn = (v: View3D) => {
    setSpin(false);
    const c = controls.current;
    if (!c) return;
    if (v === "dessus") c.rotateTo(0, 0.25, true);
    else c.rotateTo(AZIMUTH[v], kind === "cap" || kind === "mug" ? Math.PI / 2.6 : Math.PI / 2.15, true);
  };
  if (!supported) return <p className="grid h-full place-items-center p-6 text-center text-sm text-muted">La vue 3D n&apos;est pas disponible sur cet appareil. L&apos;aperçu 2D reste à jour.</p>;
  const btn = "rounded-full px-2.5 py-1 text-xs font-bold text-brun hover:bg-sable";
  const views: View3D[] = garment || kind === "tote" ? ["face", "trois-quarts", "gauche", "dos", "droite"] : kind === "cap" ? ["face", "trois-quarts", "gauche", "dos", "dessus"] : ["face", "gauche", "dos", "droite", "dessus"];
  const label: Record<View3D, string> = { face: "Face", "trois-quarts": "3/4", gauche: garment ? "Côté gauche" : "Gauche", dos: "Dos", droite: garment ? "Côté droit" : "Droite", dessus: "Dessus" };
  return (
    <div className="relative h-full w-full" style={{ background: "radial-gradient(120% 90% at 50% 35%, #FFFFFF 0%, #F6F1E8 55%, #EADFCB 100%)" }}>
      <Canvas frameloop={spin ? "always" : "demand"} dpr={[1, 2]} shadows camera={{ fov: 28, near: 0.01, far: 30, position: [0, 0.4, 2] }}
        gl={{ antialias: true, preserveDrawingBuffer: false }} aria-label="Vue 3D réaliste du produit : glisser pour tourner, molette ou pincer pour zoomer">
        <Scene props={props} kind={kind} controls={controls} spin={spin} />
      </Canvas>
      <div className="absolute left-3 top-3 flex items-center gap-1 rounded-full bg-white/90 p-1 shadow">
        <button type="button" onClick={() => setSpin((s) => !s)} aria-pressed={spin} className={`rounded-full px-3 py-1 text-xs font-bold ${spin ? "bg-brun text-ivoire" : "text-brun hover:bg-sable"}`}>{spin ? "Pause" : "Faire tourner"}</button>
        <button type="button" onClick={() => { setSpin(false); controls.current?.reset(true); }} className={btn}>Recentrer</button>
      </div>
      <div className="absolute inset-x-0 bottom-3 flex justify-center">
        <div className="flex flex-wrap items-center justify-center gap-0.5 rounded-full bg-white/90 p-1 shadow" role="group" aria-label="Angle de vue">
          {views.map((v) => <button key={v} type="button" onClick={() => turn(v)} className={btn}>{label[v]}</button>)}
        </div>
      </div>
    </div>
  );
}
