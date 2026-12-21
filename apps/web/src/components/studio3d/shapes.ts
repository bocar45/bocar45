/**
 * Realistic product models built in code (no external model or service): garments are shaped like a garment on an
 * invisible mannequin (shoulder slope, chest, drape folds, ribbed neck, cuffs and hem, hood, pocket, polo collar);
 * mug, bottle, tote bag and cap follow their real dimensions. Everything is in millimetres; the viewer scales to metres.
 * Conventions shared with the studio and the production files: seen from the front, +x is the viewer's right (= the
 * wearer's LEFT), y goes up, the front faces +z.
 */
import * as THREE from "three";

export type Kind3D = "tee" | "polo" | "sweat" | "hoodie" | "tote" | "cap" | "mug" | "bottle";

export function kind3dFor(slug: string): Kind3D {
  const s = slug.toLowerCase();
  if (/hood/.test(s)) return "hoodie";
  if (/sweat|pull/.test(s)) return "sweat";
  if (/polo/.test(s)) return "polo";
  if (/casquette|cap\b|cap-|bob/.test(s)) return "cap";
  if (/mug|tasse/.test(s)) return "mug";
  if (/gourde|bouteille|bottle|thermos/.test(s)) return "bottle";
  if (/tote|sac/.test(s)) return "tote";
  return "tee";
}

export const isGarment = (k: Kind3D): k is "tee" | "polo" | "sweat" | "hoodie" => k === "tee" || k === "polo" || k === "sweat" || k === "hoodie";

// ───────────────────────────── small maths ─────────────────────────────

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function hash(n: number) { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }
/** Smooth value noise in 2D (deterministic: the same garment every time). */
export function noise2(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const h = (i: number, j: number) => hash(i * 57 + j * 131);
  return lerp(lerp(h(xi, yi), h(xi + 1, yi), u), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), u), v) * 2 - 1;
}
/** Piecewise-linear profile through (y, value) points sorted by decreasing y. */
function profile(points: [number, number][], y: number) {
  if (y >= points[0]![0]) return points[0]![1];
  for (let i = 1; i < points.length; i++) {
    const [y1, v1] = points[i]!;
    const [y0, v0] = points[i - 1]!;
    if (y >= y1) { const t = (y0 - y) / (y0 - y1); return v0 + (v1 - v0) * (t * t * (3 - 2 * t)); }
  }
  return points[points.length - 1]![1];
}

/** Grid surface (cols × rows) from a point function, with uv in "tile" units for the fabric normal map. */
function gridGeometry(cols: number, rows: number, at: (i: number, j: number) => [number, number, number], uvAt: (i: number, j: number) => [number, number], closedU = false) {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) { pos.push(...at(i, j)); uv.push(...uvAt(i, j)); }
  const w = cols + 1;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    if (!closedU && i === cols) continue;
    const a = j * w + i, b = a + 1, c = a + w, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Tube with a varying cross-section swept along a curve (straps, ribs, hood, handles). */
function sweep(curve: THREE.Curve<THREE.Vector3>, steps: number, sides: number, radius: (t: number) => [number, number], closed = false, up = new THREE.Vector3(0, 1, 0)) {
  const frames = curve.computeFrenetFrames(steps, closed);
  return gridGeometry(sides, steps, (i, j) => {
    const t = j / steps;
    const p = curve.getPointAt(t);
    const n = frames.normals[j]!, b = frames.binormals[j]!;
    const [rx, ry] = radius(t);
    const a = (i / sides) * Math.PI * 2;
    void up;
    return [p.x + (Math.cos(a) * n.x * rx + Math.sin(a) * b.x * ry), p.y + (Math.cos(a) * n.y * rx + Math.sin(a) * b.y * ry), p.z + (Math.cos(a) * n.z * rx + Math.sin(a) * b.z * ry)];
  }, (i, j) => [i / sides * 4, j / steps * 20]);
}

// ───────────────────────────── garments ─────────────────────────────

export interface GarmentSpec {
  length: number; shoulderW: number; slope: number;
  neckA: number; neckB: number; dropFront: number; dropBack: number;
  chestA: number; chestB: number; hemA: number; hemB: number;
  sleeveLen: number; sleeveR0: number; sleeveR1: number; sleeveAngle: number;
  cuff: number; hemRib: number; collar: "crew" | "polo" | "hood"; pocket: boolean;
}

export const GARMENT_SPECS: Record<"tee" | "polo" | "sweat" | "hoodie", GarmentSpec> = {
  tee: { length: 720, shoulderW: 228, slope: 48, neckA: 86, neckB: 74, dropFront: 82, dropBack: 22, chestA: 214, chestB: 138, hemA: 220, hemB: 140, sleeveLen: 215, sleeveR0: 94, sleeveR1: 84, sleeveAngle: 0.6, cuff: 0, hemRib: 0, collar: "crew", pocket: false },
  polo: { length: 735, shoulderW: 230, slope: 46, neckA: 82, neckB: 70, dropFront: 60, dropBack: 22, chestA: 216, chestB: 140, hemA: 222, hemB: 142, sleeveLen: 225, sleeveR0: 95, sleeveR1: 82, sleeveAngle: 0.58, cuff: 22, hemRib: 0, collar: "polo", pocket: false },
  sweat: { length: 690, shoulderW: 236, slope: 44, neckA: 88, neckB: 76, dropFront: 78, dropBack: 22, chestA: 226, chestB: 150, hemA: 208, hemB: 138, sleeveLen: 610, sleeveR0: 98, sleeveR1: 50, sleeveAngle: 0.2, cuff: 70, hemRib: 70, collar: "crew", pocket: false },
  hoodie: { length: 710, shoulderW: 240, slope: 44, neckA: 92, neckB: 80, dropFront: 70, dropBack: 24, chestA: 232, chestB: 154, hemA: 212, hemB: 140, sleeveLen: 620, sleeveR0: 100, sleeveR1: 50, sleeveAngle: 0.2, cuff: 70, hemRib: 70, collar: "hood", pocket: true },
};

const neckDrop = (s: GarmentSpec, th: number) => { const c = Math.cos(th); return (c > 0 ? s.dropFront : s.dropBack) * c * c; };

/** Torso of the garment: columns around the body (θ, front centre at θ = 0), rows from the neckline to the hem. */
export function torsoGeometry(s: GarmentSpec) {
  const cols = 220, rows = 150;
  const A = (y: number) => profile([[0, s.chestA + 6], [-200, s.chestA], [-450, s.chestA - 6], [-(s.length - s.hemRib), s.hemA + (s.hemRib ? 10 : 0)], [-s.length, s.hemA]], y);
  const B = (y: number) => profile([[0, s.chestB * 0.78], [-180, s.chestB], [-450, s.chestB * 0.95], [-(s.length - s.hemRib), s.hemB + (s.hemRib ? 6 : 0)], [-s.length, s.hemB]], y);
  return gridGeometry(cols, rows, (i, j) => {
    const th = -Math.PI / 2 + (i / cols) * Math.PI * 2;
    const sn = Math.sin(th), cs = Math.cos(th);
    const yn = -neckDrop(s, th);
    const t = Math.pow(j / rows, 1.18);
    const y = yn + (-s.length - yn) * t;
    // yoke: the neckline opens into the shoulders over a short depth (deeper on the sides = shoulder slope)
    const yokeDepth = 22 + s.slope * 0.9 * Math.abs(sn);
    const k = smooth(0, 1, (yn - y) / yokeDepth);
    const ease = 1 - Math.pow(1 - k, 2.2);
    const a = lerp(s.neckA, A(y), ease), b = lerp(s.neckB, B(y), ease);
    const yy = y;
    // folds: soft vertical drape growing towards the hem, creases under the arms, a little irregularity everywhere
    const depth = -y;
    const hemW = smooth(220, s.length, depth);
    let d = 3.2 * hemW * Math.sin(th * 5 + 2.2 * noise2(th * 1.5, depth / 220)) * (0.6 + 0.4 * noise2(th * 3, depth / 120)) + 1.6 * noise2(th * 3.5, depth / 90);
    const side = smooth(0.62, 0.95, Math.abs(sn)) * smooth(60, 140, depth) * (1 - smooth(260, 380, depth));
    d += side * 3.5 * Math.sin((depth + Math.abs(sn) * 90 * Math.sign(cs || 1)) / 24) * (0.5 + 0.5 * noise2(th * 6, depth / 60));
    // ribbed hem and neck band (knit ribs)
    if (s.hemRib && depth > s.length - s.hemRib) d += 0.9 * Math.sin(th * 150) - 2;
    // kangaroo pocket: raised patch with a stitched edge
    if (s.pocket && cs > 0) {
      const top = s.length - 300, bot = s.length - 85;
      const half = lerp(140, 178, smooth(top, bot, depth));
      const x = a * sn;
      const inside = smooth(-6, 0, half - Math.abs(x)) * smooth(top - 6, top, depth) * (1 - smooth(bot, bot + 6, depth));
      const edge = Math.max(0, 1 - Math.abs(Math.abs(x) - half) / 4) * (depth > top && depth < bot ? 1 : 0);
      d += inside * 3.2 - edge * 1.4;
    }
    // polo placket: raised strip below the collar
    if (s.collar === "polo" && cs > 0.95 && depth < s.dropFront + 150) d += 1.6 * smooth(0.95, 0.985, cs);
    // outward normal of the elliptic section
    const nx = sn / a, nz = cs / b, nl = Math.hypot(nx, nz) || 1;
    return [a * sn + (d * nx) / nl, yy, b * cs + (d * nz) / nl];
  }, (i, j) => {
    const th = -Math.PI / 2 + (i / cols) * Math.PI * 2;
    return [(th * 190) / 4, (-(j / rows) * s.length) / 4];
  }, true);
}

export interface SleeveFrame { start: THREE.Vector3; dir: THREE.Vector3; out: THREE.Vector3; side: 1 | -1 }

/** Sleeve axis: +1 = viewer's right = wearer's LEFT sleeve. */
export function sleeveFrame(s: GarmentSpec, side: 1 | -1): SleeveFrame {
  const a = s.sleeveAngle;
  return {
    start: new THREE.Vector3(side * (s.shoulderW - 58), -s.slope - 58, 0),
    dir: new THREE.Vector3(side * Math.sin(a), -Math.cos(a), 0),
    out: new THREE.Vector3(side * Math.cos(a), Math.sin(a), 0),
    side,
  };
}

export function sleeveGeometry(s: GarmentSpec, side: 1 | -1) {
  const f = sleeveFrame(s, side);
  const cols = 64, rows = s.sleeveLen > 400 ? 120 : 50;
  const z = new THREE.Vector3(0, 0, 1);
  return gridGeometry(cols, rows, (i, j) => {
    const sAlong = -60 + ((s.sleeveLen + 60) * j) / rows;
    const ph = (i / cols) * Math.PI * 2;
    const u = clamp01(sAlong / s.sleeveLen);
    // inside the torso the sleeve tapers away, so nothing pokes above the shoulder
    let r = lerp(s.sleeveR0 * 1.06, s.sleeveR1, Math.pow(u, 0.8)) * (0.55 + 0.45 * smooth(-60, 10, sAlong));
    const inCuff = s.cuff > 0 && sAlong > s.sleeveLen - s.cuff;
    if (inCuff) r = s.sleeveR1 * 0.92;
    // folds: soft rings along the sleeve, bunching above the cuff on long sleeves
    let d = 2.2 * Math.sin(sAlong / 26 + 1.4 * Math.sin(ph * 2 + side)) + 1.5 * noise2(ph * 2, sAlong / 50);
    if (s.sleeveLen > 400) d += 4 * smooth(s.sleeveLen - s.cuff - 160, s.sleeveLen - s.cuff - 20, sAlong) * Math.sin(sAlong / 14 + ph);
    if (inCuff) d = 0.8 * Math.sin(ph * 70);
    const rr = r + d;
    const c = f.start.clone().addScaledVector(f.dir, sAlong);
    const p = c.addScaledVector(f.out, Math.cos(ph) * rr).addScaledVector(z, Math.sin(ph) * rr * 0.86);
    return [p.x, p.y, p.z];
  }, (i, j) => [(i / cols) * (2 * Math.PI * 90) / 4, (j / rows) * s.sleeveLen / 4], true);
}

/** Ribbed neck band (crew neck). */
export function neckBandGeometry(s: GarmentSpec) {
  const pts: THREE.Vector3[] = [];
  for (let k = 0; k < 64; k++) {
    const th = (k / 64) * Math.PI * 2;
    pts.push(new THREE.Vector3((s.neckA + 4) * Math.sin(th), -neckDrop(s, th) + 2, (s.neckB + 4) * Math.cos(th)));
  }
  return sweep(new THREE.CatmullRomCurve3(pts, true), 128, 12, () => [7, 9], true);
}

/** Polo collar: a band standing up, then folded down over the shoulders, open at the front placket. */
export function poloCollarGeometry(s: GarmentSpec) {
  const cols = 90, rows = 14;
  return gridGeometry(cols, rows, (i, j) => {
    const th = 0.22 + (i / cols) * (Math.PI * 2 - 0.44);
    const sn = Math.sin(th), cs = Math.cos(th);
    const v = j / rows;
    const yn = -neckDrop(s, th);
    const base = new THREE.Vector3((s.neckA + 2) * sn, yn + 2, (s.neckB + 2) * cs);
    const out = new THREE.Vector3(sn, 0, cs).normalize();
    const stand = Math.min(v / 0.35, 1) * 26;
    const fold = Math.max(0, (v - 0.35) / 0.65);
    const front = smooth(0.8, 1, cs);
    const p = base.clone().add(new THREE.Vector3(0, stand - fold * (34 + 10 * front), 0)).addScaledVector(out, 4 + fold * (40 + 18 * front));
    return [p.x, p.y, p.z];
  }, (i, j) => [i / 3, j / 3]);
}

/** Hood lying on the shoulders and back (hood down), and the two drawstrings. */
export function hoodGeometry(s: GarmentSpec) {
  const pts: THREE.Vector3[] = [];
  const n = 40;
  for (let k = 0; k <= n; k++) {
    const th = 0.42 + (k / n) * (Math.PI * 2 - 0.84);
    const back = Math.pow(Math.max(0, -Math.cos(th)), 1.2);
    pts.push(new THREE.Vector3((s.neckA + 26 + 22 * back) * Math.sin(th), -neckDrop(s, th) + 8 - 70 * back, (s.neckB + 30 + 40 * back) * Math.cos(th)));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return sweep(curve, 120, 20, (t) => { const back = Math.sin(Math.PI * t); return [16 + 34 * back, 20 + 52 * back]; });
}

export function drawstringGeometries(s: GarmentSpec) {
  return [-1, 1].map((side) => {
    const x = side * 38, z = s.neckB + 18, y0 = -s.dropFront + 6;
    const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(x, y0, z), new THREE.Vector3(x + side * 4, y0 - 80, z + 10), new THREE.Vector3(x + side * 2, y0 - 170, z + 16), new THREE.Vector3(x - side * 3, y0 - 235, z + 18)]);
    return sweep(curve, 40, 8, () => [2.6, 2.6]);
  });
}

export function buttonPositions(s: GarmentSpec) {
  return [0, 1, 2].map((k) => new THREE.Vector3(0, -s.dropFront - 30 - k * 42, s.chestB * 0.86 + 4));
}

// ───────────────────────────── mug, bottle ─────────────────────────────

export const MUG = { r: 41, h: 95, printH: 86, bottom: 5 };

export function mugGeometries() {
  const { r, h, bottom, printH } = MUG;
  const body = new THREE.CylinderGeometry(r, r, printH, 180, 1, true, -Math.PI, Math.PI * 2);
  body.translate(0, bottom + printH / 2, 0);
  const base = new THREE.LatheGeometry([new THREE.Vector2(0.01, 0.4), new THREE.Vector2(33, 0), new THREE.Vector2(37.5, 0.6), new THREE.Vector2(39.8, 2.2), new THREE.Vector2(r, bottom)], 128);
  const top = bottom + printH;
  const lip = new THREE.LatheGeometry([new THREE.Vector2(r, top), new THREE.Vector2(r, h - 2), new THREE.Vector2(r - 0.6, h - 0.4), new THREE.Vector2(r - 1.8, h), new THREE.Vector2(r - 3.2, h - 0.6), new THREE.Vector2(r - 3.6, h - 3), new THREE.Vector2(r - 3.6, 9), new THREE.Vector2(r - 8, 7.2), new THREE.Vector2(0.01, 7)], 128);
  const handle = sweep(new THREE.CatmullRomCurve3([
    new THREE.Vector3(r - 3, 78, 0), new THREE.Vector3(r + 16, 80, 0), new THREE.Vector3(r + 29, 66, 0), new THREE.Vector3(r + 30, 42, 0),
    new THREE.Vector3(r + 20, 24, 0), new THREE.Vector3(r - 3, 20, 0),
  ]), 60, 18, () => [5.6, 8]);
  return { body, base, lip, handle };
}

export const BOTTLE = { r: 36, printFrom: 22, printH: 150 };

export function bottleGeometries() {
  const prof = [[0.01, 0], [30, 0], [34.5, 1.5], [36, 5], [36, 182], [34, 196], [26, 208], [20, 214], [19, 216], [19, 232]] as const;
  const body = new THREE.LatheGeometry(prof.map(([x, y]) => new THREE.Vector2(x, y)), 128);
  const band = new THREE.CylinderGeometry(BOTTLE.r + 0.25, BOTTLE.r + 0.25, BOTTLE.printH, 160, 1, true, -Math.PI, Math.PI * 2);
  band.translate(0, BOTTLE.printFrom + BOTTLE.printH / 2, 0);
  const cap = new THREE.LatheGeometry([[0.01, 226], [21, 226], [22.5, 228], [22.5, 258], [21.5, 262], [0.01, 263]].map(([x, y]) => new THREE.Vector2(x!, y!)), 96);
  return { body, band, cap };
}

// ───────────────────────────── tote bag ─────────────────────────────

export const TOTE = { w: 380, h: 400 };

export function toteGeometries() {
  const { w, h } = TOTE;
  const panel = (side: 1 | -1) => gridGeometry(80, 80, (i, j) => {
    const u = (i / 80) * 2 - 1, v = j / 80;
    const x = u * (w / 2);
    const bulge = 26 * Math.pow(1 - u * u, 0.7) * Math.pow(Math.sin(Math.PI * Math.min(1, v * 1.08)), 0.6) + 5 * v;
    const sag = 3 * noise2(u * 3 + side, v * 4) + 2.5 * Math.sin(u * 9 + v * 3) * (1 - v);
    return [x, v * h, side * (bulge + sag + 1.5)];
  }, (i, j) => [((i / 80) * w) / 3, ((j / 80) * h) / 3]);
  const strap = (side: 1 | -1) => {
    const z = side * 9;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-72, h - 30, z), new THREE.Vector3(-78, h + 120, z * 1.2), new THREE.Vector3(-48, h + 255, z), new THREE.Vector3(0, h + 285, z),
      new THREE.Vector3(48, h + 255, z), new THREE.Vector3(78, h + 120, z * 1.2), new THREE.Vector3(72, h - 30, z),
    ]);
    return sweep(curve, 90, 10, () => [2, 13]);
  };
  return { front: panel(1), back: panel(-1), strapFront: strap(1), strapBack: strap(-1) };
}

// ───────────────────────────── cap ─────────────────────────────

export const CAP = { r: 92, sy: 1.04, sz: 1.12 };

export function capGeometries() {
  const { r, sy, sz } = CAP;
  const crown = new THREE.SphereGeometry(r, 128, 64, 0, Math.PI * 2, 0, Math.PI / 2);
  // the front panels are a little higher and flatter (structured cap)
  const p = crown.attributes.position as THREE.BufferAttribute;
  for (let k = 0; k < p.count; k++) {
    const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
    const front = smooth(0, r, z);
    p.setXYZ(k, x, y * sy * (1 + 0.1 * front - 0.08 * smooth(0, r, -z)), z * sz * (1 - 0.05 * front * (y / r)));
  }
  crown.computeVertexNormals();
  const seams = [0, 1, 2, 3, 4, 5].map((k) => {
    const a = (k / 6) * Math.PI * 2;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 24; i++) {
      const phi = (i / 24) * (Math.PI / 2) * 0.97;
      const x = r * Math.sin(phi) * Math.sin(a), y = r * Math.cos(phi), z = r * Math.sin(phi) * Math.cos(a);
      const front = smooth(0, r, z);
      pts.push(new THREE.Vector3(x * 1.003, y * sy * (1 + 0.1 * front - 0.08 * smooth(0, r, -z)) + 0.3, z * sz * (1 - 0.05 * front * (y / r)) * 1.003));
    }
    return sweep(new THREE.CatmullRomCurve3(pts), 40, 6, () => [0.7, 0.7]);
  });
  const visor = gridGeometry(60, 20, (i, j) => {
    const u = (i / 60) * 2 - 1, v = j / 20;
    const beta = u * 0.92;
    const bx = r * Math.sin(beta), bz = r * Math.cos(beta) * sz;
    const out = new THREE.Vector3(Math.sin(beta) * 0.55, 0, Math.cos(beta)).normalize();
    const L = 74 * (1 - 0.55 * u * u);
    return [bx + out.x * L * v, 2 - 7 * v * v - 14 * u * u * v, bz + out.z * L * v];
  }, (i, j) => [i, j]);
  const button = new THREE.SphereGeometry(8, 24, 12);
  button.scale(1, 0.45, 1);
  button.translate(0, r * sy * 1.0 + 1, 0);
  const band = new THREE.TorusGeometry(r * 0.985, 2.4, 8, 96);
  band.rotateX(Math.PI / 2);
  band.scale(1, 1, sz);
  band.translate(0, 2, 0);
  return { crown, seams, visor, button, band };
}

// ───────────────────────────── fabric textures ─────────────────────────────

/** Tileable normal map: jersey knit, canvas weave or twill (generated, no image file). */
export function fabricNormalMap(kind: "knit" | "weave" | "twill", size = 128) {
  const data = new Uint8Array(size * size * 4);
  const hgt = (x: number, y: number) => {
    const u = (x / size) * Math.PI * 2, v = (y / size) * Math.PI * 2;
    if (kind === "knit") return 0.5 * Math.abs(Math.sin(u * 2)) * (0.7 + 0.3 * Math.sin(v * 4 + Math.sin(u * 2) * 1.5));
    if (kind === "weave") return 0.5 * (Math.sin(u * 12) * Math.sin(v * 12) > 0 ? Math.abs(Math.sin(u * 12)) : Math.abs(Math.sin(v * 12)));
    return 0.5 * (0.5 + 0.5 * Math.sin((u + v) * 10));
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = hgt((x + 1) % size, y) - hgt((x - 1 + size) % size, y);
    const dy = hgt(x, (y + 1) % size) - hgt(x, (y - 1 + size) % size);
    const n = new THREE.Vector3(-dx * 2.2, -dy * 2.2, 1).normalize();
    const o = (y * size + x) * 4;
    data[o] = (n.x * 0.5 + 0.5) * 255; data[o + 1] = (n.y * 0.5 + 0.5) * 255; data[o + 2] = (n.z * 0.5 + 0.5) * 255; data[o + 3] = 255;
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}
