import Module, { type CrossSection, type Manifold, type ManifoldToplevel, type Polygons, type SimplePolygon, type Vec2, type Vec3 } from "manifold-3d";
import manifoldWasmUrl from "manifold-3d/manifold.wasm?url";
import { AnimationClip, BufferGeometry, Float32BufferAttribute, Group, Matrix4, Mesh, MeshStandardMaterial, Uint32BufferAttribute, Vector2, Vector3 } from "three";

/**
 * Browser compatibility shim for Clay Engine's `"clay/modeling"` CAD/CSG module,
 * backed by `manifold-3d` (WASM) for 2D polygon offsets/booleans and 3D CSG/hull/extrusion.
 *
 * Coordinate convention:
 * - Clay modeller space: Z-up, -Y forward, +X left.
 * - Three.js character space (exposed via `part.mesh`): Y-up, +Z forward, +X left.
 *   Mapping modeller (mx, my, mz) -> mesh (mx, mz, -my).
 */

export type ModelWithAnimations = { root: Group; animations: AnimationClip[] };

let wasm: ManifoldToplevel | null = null;
let initPromise: Promise<void> | null = null;

/** Initialize the manifold-3d WASM module (must be awaited once before baking). */
export async function initModeling(wasmUrl: string = manifoldWasmUrl): Promise<void> {
    if (wasm !== null) { return; }
    if (initPromise === null) {
        initPromise = (async () => {
            const loaded = await Module({
                locateFile: () => wasmUrl,
            });
            loaded.setup();
            wasm = loaded;
        })();
    }
    await initPromise;
}

function M(): ManifoldToplevel {
    if (wasm === null) { throw new Error("clay/modeling not initialized: await initModeling() first"); }
    return wasm;
}

/* ---------- detail / quality state ---------- */

const DEFAULT_DETAIL = 12;
let currentDetail = DEFAULT_DETAIL;

export function units(_unit: string): void {
    // All dimensions in anime-pilot are already in metres.
}

export function detail(level: number): void;
export function detail<T>(level: number, fn: () => T): T;
export function detail<T>(level: number, fn?: () => T): T | void {
    const next = level <= 0 ? DEFAULT_DETAIL : level;
    if (fn === undefined) {
        currentDetail = next;
        return;
    }
    const prev = currentDetail;
    currentDetail = next;
    try {
        return fn();
    } finally {
        currentDetail = prev;
    }
}

function circleSegments(): number {
    return Math.max(8, Math.round(currentDetail * 1.5));
}

function filletSegments(): number {
    return Math.max(2, Math.round(currentDetail * 0.35));
}

/* ---------- 2D Profiles ---------- */

export class Profile {
    readonly polygons: SimplePolygon[];
    constructor(polygons: SimplePolygon[]) {
        this.polygons = polygons;
    }
}

function signedArea(poly: SimplePolygon): number {
    let a = 0;
    for (let i = 0; i < poly.length; i++) {
        const [x0, y0] = poly[i];
        const [x1, y1] = poly[(i + 1) % poly.length];
        a += x0 * y1 - x1 * y0;
    }
    return a * 0.5;
}

function ensureCCW(poly: SimplePolygon): SimplePolygon {
    return signedArea(poly) < 0 ? poly.slice().reverse() : poly;
}

function roundPolygonCorners(pts: SimplePolygon, radius: number): SimplePolygon {
    if (radius <= 1e-7 || pts.length < 3) { return pts; }
    const n = pts.length;
    const segs = filletSegments();
    const out: SimplePolygon = [];
    for (let i = 0; i < n; i++) {
        const prev = pts[(i - 1 + n) % n];
        const curr = pts[i];
        const next = pts[(i + 1) % n];
        const v1x = prev[0] - curr[0], v1y = prev[1] - curr[1];
        const v2x = next[0] - curr[0], v2y = next[1] - curr[1];
        const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
        if (l1 < 1e-9 || l2 < 1e-9) { out.push(curr); continue; }
        const u1x = v1x / l1, u1y = v1y / l1;
        const u2x = v2x / l2, u2y = v2y / l2;
        const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
        const angle = Math.acos(dot);
        if (angle > Math.PI - 1e-4 || angle < 1e-4) { out.push(curr); continue; }
        const half = angle * 0.5;
        const tanHalf = Math.tan(half);
        const maxDist = Math.min(l1, l2) * 0.45;
        const dist = Math.min(radius / tanHalf, maxDist);
        const effR = dist * tanHalf;
        if (effR < 1e-7) { out.push(curr); continue; }
        const p1x = curr[0] + u1x * dist, p1y = curr[1] + u1y * dist;
        const p2x = curr[0] + u2x * dist, p2y = curr[1] + u2y * dist;
        // Bisector direction toward arc center.
        const bx = u1x + u2x, by = u1y + u2y;
        const bl = Math.hypot(bx, by);
        if (bl < 1e-9) { out.push(curr); continue; }
        const centerDist = effR / Math.sin(half);
        const cx = curr[0] + (bx / bl) * centerDist;
        const cy = curr[1] + (by / bl) * centerDist;
        const a1 = Math.atan2(p1y - cy, p1x - cx);
        const a2 = Math.atan2(p2y - cy, p2x - cx);
        let da = a2 - a1;
        while (da > Math.PI) { da -= Math.PI * 2; }
        while (da < -Math.PI) { da += Math.PI * 2; }
        for (let s = 0; s <= segs; s++) {
            const a = a1 + da * (s / segs);
            out.push([cx + Math.cos(a) * effR, cy + Math.sin(a) * effR]);
        }
    }
    return out;
}

function toCrossSection(profile: Profile): CrossSection {
    return new (M().CrossSection)(profile.polygons as Polygons, "EvenOdd");
}

function fromCrossSection(cs: CrossSection): Profile {
    const polys = cs.toPolygons();
    cs.delete();
    return new Profile(polys);
}

export function rect(width: number, height: number, round = 0): Profile {
    const hw = width * 0.5, hh = height * 0.5;
    const base: SimplePolygon = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
    return new Profile([round > 0 ? roundPolygonCorners(base, round) : base]);
}

export function poly(points: Vector2[], round = 0): Profile {
    const raw: SimplePolygon = points.map((p) => [p.x, p.y]);
    // Remove duplicate consecutive points.
    const clean: SimplePolygon = [];
    for (let i = 0; i < raw.length; i++) {
        const prev = clean[clean.length - 1];
        if (prev === undefined || Math.hypot(raw[i][0] - prev[0], raw[i][1] - prev[1]) > 1e-7) {
            clean.push(raw[i]);
        }
    }
    if (clean.length > 1) {
        const first = clean[0], last = clean[clean.length - 1];
        if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-7) { clean.pop(); }
    }
    const ccw = ensureCCW(clean);
    return new Profile([round > 0 ? roundPolygonCorners(ccw, round) : ccw]);
}

export function circle(diameter: number): Profile {
    const r = diameter * 0.5;
    const n = circleSegments();
    const pts: SimplePolygon = [];
    for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        pts.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    return new Profile([pts]);
}

export function ellipse(width: number, height: number): Profile {
    const rx = width * 0.5, ry = height * 0.5;
    const n = circleSegments();
    const pts: SimplePolygon = [];
    for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        pts.push([Math.cos(a) * rx, Math.sin(a) * ry]);
    }
    return new Profile([pts]);
}

export function atProfile(profile: Profile, transform: { x?: number; y?: number; r?: number }): Profile {
    const dx = transform.x ?? 0, dy = transform.y ?? 0, rad = ((transform.r ?? 0) * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    return new Profile(
        profile.polygons.map((ring) =>
            ring.map(([x, y]): Vec2 => [x * c - y * s + dx, x * s + y * c + dy]),
        ),
    );
}

export function offset(profile: Profile, delta: number): Profile {
    if (Math.abs(delta) < 1e-9) { return profile; }
    const cs = toCrossSection(profile);
    const out = cs.offset(delta, "Round", 2, Math.max(8, filletSegments() * 2)).simplify(1e-6);
    cs.delete();
    return fromCrossSection(out);
}

export function addProfiles(a: Profile, b: Profile): Profile {
    const ca = toCrossSection(a), cb = toCrossSection(b);
    const res = ca.add(cb);
    ca.delete(); cb.delete();
    return fromCrossSection(res);
}

export function subtractProfiles(a: Profile, b: Profile): Profile {
    const ca = toCrossSection(a), cb = toCrossSection(b);
    const res = ca.subtract(cb);
    ca.delete(); cb.delete();
    return fromCrossSection(res);
}

/* ---------- 3D Paths & Splines ---------- */

export class Path {
    readonly points: Vector3[];
    readonly closed: boolean;
    constructor(points: Vector3[], closed = false) {
        this.points = points.map((p) => p.clone());
        this.closed = closed;
    }
}

function evalCatmullRom(points: Vector3[], t: number, closed: boolean): Vector3 {
    const n = points.length;
    const spans = closed ? n : n - 1;
    const x = Math.max(0, Math.min(0.999999, t)) * spans;
    const i = Math.floor(x), f = x - i;
    const at = (k: number): Vector3 => closed ? points[((k % n) + n) % n] : points[Math.max(0, Math.min(n - 1, k))];
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    const f2 = f * f, f3 = f2 * f;
    const w0 = -0.5 * f3 + f2 - 0.5 * f;
    const w1 = 1.5 * f3 - 2.5 * f2 + 1;
    const w2 = -1.5 * f3 + 2 * f2 + 0.5 * f;
    const w3 = 0.5 * f3 - 0.5 * f2;
    return new Vector3(
        p0.x * w0 + p1.x * w1 + p2.x * w2 + p3.x * w3,
        p0.y * w0 + p1.y * w1 + p2.y * w2 + p3.y * w3,
        p0.z * w0 + p1.z * w1 + p2.z * w2 + p3.z * w3,
    );
}

export function spline(points: Vector3[], closed = false): Path | Profile {
    const perSpan = Math.max(4, Math.round(currentDetail * 0.75));
    const total = (closed ? points.length : Math.max(1, points.length - 1)) * perSpan;
    if (closed) {
        const ring: SimplePolygon = [];
        for (let i = 0; i < total; i++) {
            const p = evalCatmullRom(points, i / total, true);
            ring.push([p.x, p.y]);
        }
        return new Profile([ensureCCW(ring)]);
    }
    const sampled: Vector3[] = [];
    for (let i = 0; i <= total; i++) {
        sampled.push(evalCatmullRom(points, i / total, false));
    }
    return new Path(sampled, false);
}

/* ---------- 3D Part Wrapper ---------- */

type ExtrudeMeta = {
    kind: "extrude";
    profile: Profile;
    zMin: number;
    zMax: number;
};

type CylinderMeta = {
    kind: "cylinder";
    radius: number;
    height: number;
};

type BoxMeta = {
    kind: "box";
    w: number;
    d: number;
    h: number;
};

type PartMeta = ExtrudeMeta | CylinderMeta | BoxMeta | null;

export class Part {
    readonly name: string;
    solid: Manifold | null;
    rawGeometry: BufferGeometry | null = null;
    smoothAngle = 35;
    meta: PartMeta = null;
    private cachedMesh: Mesh | null = null;

    constructor(name: string, solid: Manifold | null, meta: PartMeta = null) {
        this.name = name;
        this.solid = solid;
        this.meta = meta;
    }

    invalidate(): void {
        if (this.cachedMesh !== null) {
            this.cachedMesh.geometry.dispose();
            this.cachedMesh = null;
        }
    }

    replaceSolid(next: Manifold, meta: PartMeta = null): void {
        if (this.solid !== null && this.solid !== next) {
            this.solid.delete();
        }
        this.solid = next;
        this.meta = meta;
        this.rawGeometry = null;
        this.invalidate();
    }

    get mesh(): Mesh {
        if (this.cachedMesh !== null) { return this.cachedMesh; }
        let geo: BufferGeometry;
        if (this.rawGeometry !== null) {
            geo = this.rawGeometry.clone();
        } else if (this.solid !== null) {
            geo = manifoldToThreeGeometry(this.solid, this.smoothAngle);
        } else {
            geo = new BufferGeometry();
            geo.setAttribute("position", new Float32BufferAttribute([], 3));
            geo.setAttribute("normal", new Float32BufferAttribute([], 3));
        }
        this.cachedMesh = new Mesh(geo, new MeshStandardMaterial());
        this.cachedMesh.name = this.name;
        return this.cachedMesh;
    }

    dispose(): void {
        this.invalidate();
        if (this.solid !== null) {
            this.solid.delete();
            this.solid = null;
        }
        if (this.rawGeometry !== null) {
            this.rawGeometry.dispose();
            this.rawGeometry = null;
        }
    }
}

/**
 * Convert a Manifold solid (Z-up, -Y forward) into a Three.js BufferGeometry (Y-up, +Z forward)
 * with sharp/smooth split normals based on `smoothAngle` (degrees).
 */
function manifoldToThreeGeometry(solid: Manifold, smoothAngle: number): BufferGeometry {
    const withNormals = solid.calculateNormals(0, smoothAngle);
    const mesh = withNormals.getMesh(0);
    const stride = mesh.numProp;
    const vp = mesh.vertProperties;
    const tv = mesh.triVerts;
    const vertCount = vp.length / stride;

    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);

    // Modeller (mx, my, mz) -> Character (mx, mz, -my)
    for (let i = 0; i < vertCount; i++) {
        const base = i * stride;
        const mx = vp[base], my = vp[base + 1], mz = vp[base + 2];
        positions[i * 3] = mx;
        positions[i * 3 + 1] = mz;
        positions[i * 3 + 2] = -my;
        if (stride >= 6) {
            const nx = vp[base + 3], ny = vp[base + 4], nz = vp[base + 5];
            const len = Math.hypot(nx, ny, nz) || 1;
            normals[i * 3] = nx / len;
            normals[i * 3 + 1] = nz / len;
            normals[i * 3 + 2] = -ny / len;
        }
    }

    const geo = new BufferGeometry();
    geo.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geo.setAttribute("normal", new Float32BufferAttribute(normals, 3));
    geo.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geo.setIndex(new Uint32BufferAttribute(new Uint32Array(tv), 1));
    if (stride < 6) {
        geo.computeVertexNormals();
    }
    withNormals.delete();
    return geo;
}

export function remove(part: Part): void {
    part.dispose();
}

export function shade(part: Part, angle: number): Part {
    part.smoothAngle = angle;
    part.invalidate();
    return part;
}

/* ---------- 3D Primitives (all stand on z = 0 in modeller space) ---------- */

export function box(name: string, width: number, depth: number, height: number): Part {
    const m = M().Manifold.cube([width, depth, height], true).translate([0, 0, height * 0.5]);
    return new Part(name, m, { kind: "box", w: width, d: depth, h: height });
}

export function cylinder(name: string, diameter: number, height: number): Part {
    const r = diameter * 0.5;
    const m = M().Manifold.cylinder(height, r, r, circleSegments(), false);
    return new Part(name, m, { kind: "cylinder", radius: r, height });
}

export function tube(name: string, outerDiameter: number, innerDiameter: number, height: number): Part {
    const segs = circleSegments();
    const outer = M().CrossSection.circle(outerDiameter * 0.5, segs);
    const inner = M().CrossSection.circle(innerDiameter * 0.5, segs);
    const ring = outer.subtract(inner);
    const m = ring.extrude(height);
    outer.delete(); inner.delete(); ring.delete();
    return new Part(name, m);
}

export function torus(name: string, majorDiameter: number, tubeDiameter: number): Part {
    const R = majorDiameter * 0.5;
    const r = tubeDiameter * 0.5;
    const segs = circleSegments();
    // Circle in XZ plane centered at (R, r), revolved around Z so bottom sits on z = 0.
    const ring: SimplePolygon = [];
    for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        ring.push([Math.max(1e-5, R + Math.cos(a) * r), r + Math.sin(a) * r]);
    }
    const m = M().Manifold.revolve([ring], segs);
    const part = new Part(name, m);
    part.smoothAngle = 100;
    return part;
}

export function revolve(name: string, points: Vector2[]): Part {
    // Points are [radius, z]. Close profile along x=0 if needed and ensure CCW.
    const poly2d: SimplePolygon = points.map((p) => [Math.max(0, p.x), p.y]);
    const m = M().Manifold.revolve([ensureCCW(poly2d)], circleSegments());
    return new Part(name, m);
}

export function extrude(name: string, profile: Profile, height: number, opts?: { both?: boolean }): Part {
    const cs = toCrossSection(profile);
    const both = opts?.both === true;
    const m = cs.extrude(height, 0, 0, 1, both);
    cs.delete();
    const zMin = both ? -height * 0.5 : 0;
    const zMax = both ? height * 0.5 : height;
    return new Part(name, m, { kind: "extrude", profile, zMin, zMax });
}

export function hull(name: string, points: Vector3[]): Part {
    const vecs: Vec3[] = points.map((p) => [p.x, p.y, p.z]);
    const m = M().Manifold.hull(vecs);
    return new Part(name, m);
}

/* ---------- Sweeps & Wires (in modeller Z-up space) ---------- */

function roundPath3D(points: Vector3[], radius: number, closed: boolean): Vector3[] {
    if (radius <= 1e-7 || points.length < 3) { return points; }
    const n = points.length;
    const segs = filletSegments();
    const out: Vector3[] = [];
    for (let i = 0; i < n; i++) {
        if (!closed && (i === 0 || i === n - 1)) {
            out.push(points[i].clone());
            continue;
        }
        const prev = points[(i - 1 + n) % n];
        const curr = points[i];
        const next = points[(i + 1) % n];
        const v1 = prev.clone().sub(curr);
        const v2 = next.clone().sub(curr);
        const l1 = v1.length(), l2 = v2.length();
        if (l1 < 1e-9 || l2 < 1e-9) { out.push(curr.clone()); continue; }
        v1.divideScalar(l1); v2.divideScalar(l2);
        const angle = Math.acos(Math.max(-1, Math.min(1, v1.dot(v2))));
        if (angle > Math.PI - 1e-4 || angle < 1e-4) { out.push(curr.clone()); continue; }
        const half = angle * 0.5;
        const tanHalf = Math.tan(half);
        const dist = Math.min(radius / tanHalf, Math.min(l1, l2) * 0.45);
        const p1 = curr.clone().addScaledVector(v1, dist);
        const p2 = curr.clone().addScaledVector(v2, dist);
        // Quadratic Bezier fillet between p1, curr, p2.
        for (let s = 0; s <= segs; s++) {
            const t = s / segs, u = 1 - t;
            out.push(new Vector3(
                u * u * p1.x + 2 * u * t * curr.x + t * t * p2.x,
                u * u * p1.y + 2 * u * t * curr.y + t * t * p2.y,
                u * u * p1.z + 2 * u * t * curr.z + t * t * p2.z,
            ));
        }
    }
    return out;
}

/** Build a smooth swept tube geometry directly in Three.js character space from modeller Z-up points. */
function buildSweepGeometry(
    pointsModel: Vector3[],
    ring2d: SimplePolygon,
    closed: boolean,
    scaleEnd: number,
): BufferGeometry {
    // Convert points to character Y-up space first: (mx, mz, -my)
    const pts = pointsModel.map((p) => new Vector3(p.x, p.z, -p.y));
    const n = pts.length;
    const sides = ring2d.length;
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    // Compute parallel-transport frames along polyline.
    const tangents: Vector3[] = [];
    for (let i = 0; i < n; i++) {
        const a = closed ? pts[(i - 1 + n) % n] : pts[Math.max(0, i - 1)];
        const b = closed ? pts[(i + 1) % n] : pts[Math.min(n - 1, i + 1)];
        const t = b.clone().sub(a);
        if (t.lengthSq() < 1e-12) { t.set(0, 1, 0); } else { t.normalize(); }
        tangents.push(t);
    }

    const frameX: Vector3[] = [];
    const frameY: Vector3[] = [];
    const initRef = Math.abs(tangents[0].y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
    let nx = new Vector3().crossVectors(initRef, tangents[0]).normalize();
    let ny = new Vector3().crossVectors(tangents[0], nx).normalize();
    frameX.push(nx.clone());
    frameY.push(ny.clone());

    for (let i = 1; i < n; i++) {
        const prevT = tangents[i - 1], currT = tangents[i];
        const axis = new Vector3().crossVectors(prevT, currT);
        const sinA = axis.length();
        if (sinA > 1e-6) {
            axis.divideScalar(sinA);
            const angle = Math.atan2(sinA, prevT.dot(currT));
            nx = nx.clone().applyAxisAngle(axis, angle);
            ny = new Vector3().crossVectors(currT, nx).normalize();
        }
        frameX.push(nx.clone());
        frameY.push(ny.clone());
    }

    // For closed loops, distribute any twist error evenly around the loop so seam matches cleanly.
    if (closed && n > 2) {
        const lastX = frameX[n - 1];
        const firstX = frameX[0];
        const firstT = tangents[0];
        const proj = lastX.clone().addScaledVector(firstT, -lastX.dot(firstT)).normalize();
        const twist = Math.atan2(new Vector3().crossVectors(proj, firstX).dot(firstT), proj.dot(firstX));
        for (let i = 1; i < n; i++) {
            const ang = (twist * i) / n;
            frameX[i].applyAxisAngle(tangents[i], ang);
            frameY[i].crossVectors(tangents[i], frameX[i]).normalize();
        }
    }

    // 2D outward normals for ring vertices.
    const ringNormals: Vec2[] = [];
    for (let s = 0; s < sides; s++) {
        const prev = ring2d[(s - 1 + sides) % sides];
        const next = ring2d[(s + 1) % sides];
        const tx = next[0] - prev[0], ty = next[1] - prev[1];
        const l = Math.hypot(tx, ty) || 1;
        ringNormals.push([ty / l, -tx / l]);
    }

    const ringsCount = closed ? n + 1 : n;
    for (let ri = 0; ri < ringsCount; ri++) {
        const i = ri % n;
        const frac = closed ? ri / n : n > 1 ? i / (n - 1) : 0;
        const sc = 1 + (scaleEnd - 1) * frac;
        const c = pts[i], fx = frameX[i], fy = frameY[i];
        for (let s = 0; s <= sides; s++) {
            const [rx, ry] = ring2d[s % sides];
            const [rnx, rny] = ringNormals[s % sides];
            positions.push(
                c.x + (fx.x * rx + fy.x * ry) * sc,
                c.y + (fx.y * rx + fy.y * ry) * sc,
                c.z + (fx.z * rx + fy.z * ry) * sc,
            );
            const nnx = fx.x * rnx + fy.x * rny;
            const nny = fx.y * rnx + fy.y * rny;
            const nnz = fx.z * rnx + fy.z * rny;
            const nl = Math.hypot(nnx, nny, nnz) || 1;
            normals.push(nnx / nl, nny / nl, nnz / nl);
            uvs.push(s / sides, frac);
        }
    }

    const row = sides + 1;
    for (let ri = 0; ri < ringsCount - 1; ri++) {
        for (let s = 0; s < sides; s++) {
            const a = ri * row + s;
            const b = a + 1;
            const c = a + row;
            const d = c + 1;
            indices.push(a, b, c, b, d, c);
        }
    }

    // Cap open ends.
    if (!closed && n >= 2) {
        const addCap = (ringIndex: number, flip: boolean): void => {
            const c = pts[ringIndex];
            const tn = tangents[ringIndex].clone().multiplyScalar(flip ? -1 : 1);
            const centerIdx = positions.length / 3;
            positions.push(c.x, c.y, c.z);
            normals.push(tn.x, tn.y, tn.z);
            uvs.push(0.5, flip ? 0 : 1);
            const frac = ringIndex / (n - 1);
            const sc = 1 + (scaleEnd - 1) * frac;
            const fx = frameX[ringIndex], fy = frameY[ringIndex];
            const start = positions.length / 3;
            for (let s = 0; s < sides; s++) {
                const [rx, ry] = ring2d[s];
                positions.push(
                    c.x + (fx.x * rx + fy.x * ry) * sc,
                    c.y + (fx.y * rx + fy.y * ry) * sc,
                    c.z + (fx.z * rx + fy.z * ry) * sc,
                );
                normals.push(tn.x, tn.y, tn.z);
                uvs.push(0.5, flip ? 0 : 1);
            }
            for (let s = 0; s < sides; s++) {
                const a = start + s, b = start + ((s + 1) % sides);
                if (flip) { indices.push(centerIdx, b, a); } else { indices.push(centerIdx, a, b); }
            }
        };
        addCap(0, true);
        addCap(n - 1, false);
    }

    const geo = new BufferGeometry();
    geo.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geo.setAttribute("normal", new Float32BufferAttribute(normals, 3));
    geo.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geo.setIndex(new Uint32BufferAttribute(indices, 1));
    return geo;
}

export function wire(
    name: string,
    path: Path,
    opts: { diameter: number; fillet?: number; closed?: boolean },
): Part {
    const isClosed = opts.closed ?? path.closed;
    const pts = opts.fillet !== undefined && opts.fillet > 0
        ? roundPath3D(path.points, opts.fillet, isClosed)
        : path.points;
    const ring = circle(opts.diameter).polygons[0];
    const part = new Part(name, null);
    part.rawGeometry = buildSweepGeometry(pts, ring, isClosed, 1);
    return part;
}

export function sweep(
    name: string,
    profile: Profile,
    path: Path,
    opts?: { scale?: number },
): Part {
    const ring = profile.polygons[0] ?? circle(0.01).polygons[0];
    const part = new Part(name, null);
    part.rawGeometry = buildSweepGeometry(path.points, ring, path.closed, opts?.scale ?? 1);
    return part;
}

/* ---------- Unused helpers kept for TypeScript compatibility with sculpt.ts ---------- */

export function station(y: number, w: number, d: number, x = 0, z = 0, power = 2): Profile {
    const n = circleSegments();
    const pts: SimplePolygon = [];
    for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const px = Math.sign(ca) * Math.pow(Math.abs(ca), 2 / power) * (w * 0.5) + x;
        const py = Math.sign(sa) * Math.pow(Math.abs(sa), 2 / power) * (d * 0.5) + z;
        pts.push([px, py]);
    }
    const p = new Profile([pts]);
    (p as unknown as { _y: number })._y = y;
    return p;
}

export function loft(name: string, _stations: Profile[]): Part {
    return box(name, 0.01, 0.01, 0.01);
}

export function body(name: string, _plan: Vector2[], _top: Vector2[], _low: Vector2[], _power?: number): Part {
    return box(name, 0.01, 0.01, 0.01);
}

/* ---------- Transforms ---------- */

export function at(
    part: Part,
    t: { x?: number; y?: number; z?: number; rx?: number; ry?: number; rz?: number },
): Part {
    const rx = t.rx ?? 0, ry = t.ry ?? 0, rz = t.rz ?? 0;
    const tx = t.x ?? 0, ty = t.y ?? 0, tz = t.z ?? 0;
    if (part.solid !== null) {
        let cur = part.solid;
        if (rx !== 0 || ry !== 0 || rz !== 0) {
            const rot = cur.rotate([rx, ry, rz]);
            cur.delete();
            cur = rot;
        }
        if (tx !== 0 || ty !== 0 || tz !== 0) {
            const tr = cur.translate([tx, ty, tz]);
            cur.delete();
            cur = tr;
        }
        // Preserve extrude meta if pure Z translation!
        let nextMeta: PartMeta = null;
        if (part.meta?.kind === "extrude" && rx === 0 && ry === 0 && rz === 0 && tx === 0 && ty === 0) {
            nextMeta = { ...part.meta, zMin: part.meta.zMin + tz, zMax: part.meta.zMax + tz };
        }
        part.solid = cur;
        part.meta = nextMeta;
        part.invalidate();
    } else if (part.rawGeometry !== null) {
        // Transform rawGeometry by converting character -> modeller -> transform -> character.
        const toModeller = new Matrix4().set(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1);
        const fromModeller = new Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
        const m = new Matrix4();
        const mRx = new Matrix4().makeRotationX((rx * Math.PI) / 180);
        const mRy = new Matrix4().makeRotationY((ry * Math.PI) / 180);
        const mRz = new Matrix4().makeRotationZ((rz * Math.PI) / 180);
        const mT = new Matrix4().makeTranslation(tx, ty, tz);
        // Global XYZ order: T * Rz * Ry * Rx
        m.copy(fromModeller).multiply(mT).multiply(mRz).multiply(mRy).multiply(mRx).multiply(toModeller);
        part.rawGeometry.applyMatrix4(m);
        part.invalidate();
    }
    return part;
}

/* ---------- Bevels, Fillets & Smoothing ---------- */

function buildBeveledExtrude(
    profile: Profile,
    zMin: number,
    zMax: number,
    bevelTop: number,
    bevelBottom: number,
): Manifold {
    const h = zMax - zMin;
    const bt = Math.min(bevelTop, h * 0.45);
    const bb = Math.min(bevelBottom, h * 0.45);
    const cs = toCrossSection(profile);
    const isSimpleConvex = cs.numContour() === 1 && (() => {
        const hcs = cs.hull();
        const ratio = cs.area() / Math.max(1e-12, hcs.area());
        hcs.delete();
        return ratio > 0.995;
    })();

    const pieces: Manifold[] = [];
    const midLo = zMin + bb;
    const midHi = zMax - bt;
    if (midHi > midLo + 1e-6) {
        pieces.push(cs.extrude(midHi - midLo).translate([0, 0, midLo]));
    }

    const addCap = (zStart: number, zEnd: number, amount: number): void => {
        if (amount <= 1e-7) { return; }
        const inset = cs.offset(-amount, "Round", 2, Math.max(6, filletSegments() * 2)).simplify(1e-6);
        if (inset.isEmpty()) {
            inset.delete();
            const lo = Math.min(zStart, zEnd), dz = Math.abs(zEnd - zStart);
            pieces.push(cs.extrude(dz).translate([0, 0, lo]));
            return;
        }
        if (isSimpleConvex) {
            // Exact single-facet 45-degree chamfer via convex hull of the two cross-sections!
            const eps = 1e-5;
            const a = cs.extrude(eps).translate([0, 0, zStart < zEnd ? zStart : zStart - eps]);
            const b = inset.extrude(eps).translate([0, 0, zStart < zEnd ? zEnd - eps : zEnd]);
            pieces.push(M().Manifold.hull([a, b]));
            a.delete(); b.delete();
        } else {
            // General concave/holed profile: stack 3 bevel steps cleanly.
            const steps = 3;
            const lo = Math.min(zStart, zEnd);
            const dz = Math.abs(zEnd - zStart) / steps;
            for (let k = 0; k < steps; k++) {
                const frac = zStart < zEnd ? (k + 0.5) / steps : (steps - 0.5 - k) / steps;
                const slice = cs.offset(-amount * frac, "Round", 2, Math.max(6, filletSegments() * 2)).simplify(1e-6);
                if (!slice.isEmpty()) {
                    pieces.push(slice.extrude(dz + 1e-5).translate([0, 0, lo + k * dz]));
                }
                slice.delete();
            }
        }
        inset.delete();
    };

    addCap(midHi, zMax, bt);
    addCap(midLo, zMin, bb);
    cs.delete();

    if (pieces.length === 0) {
        return M().Manifold.cube([1e-4, 1e-4, 1e-4], true);
    }
    if (pieces.length === 1) { return pieces[0]; }
    const combined = M().Manifold.union(pieces);
    for (const p of pieces) { p.delete(); }
    return combined;
}

export function chamfer(part: Part, size: number, which: "top" | "bottom" | "all" = "all"): Part {
    if (size <= 1e-7 || part.solid === null) { return part; }
    if (part.meta?.kind === "extrude") {
        const { profile, zMin, zMax } = part.meta;
        const bt = which === "top" || which === "all" ? size : 0;
        const bb = which === "bottom" || which === "all" ? size : 0;
        part.replaceSolid(buildBeveledExtrude(profile, zMin, zMax, bt, bb));
        return part;
    }
    if (part.meta?.kind === "cylinder") {
        const { radius: r, height: h } = part.meta;
        const b = Math.min(size, r * 0.45, h * 0.45);
        const bt = which === "top" || which === "all" ? b : 0;
        const bb = which === "bottom" || which === "all" ? b : 0;
        const prof: SimplePolygon = [
            [0, 0],
            [r - bb, 0],
            ...(bb > 0 ? [[r, bb] as Vec2] : []),
            ...(bt > 0 ? [[r, h - bt] as Vec2] : []),
            [r - bt, h],
            [0, h],
        ];
        part.replaceSolid(M().Manifold.revolve([prof], circleSegments()));
        return part;
    }
    return part;
}

export function chamferEdges(part: Part, size: number, which: ("top" | "bottom" | "all")[]): Part {
    const hasTop = which.includes("top") || which.includes("all");
    const hasBottom = which.includes("bottom") || which.includes("all");
    if (hasTop && hasBottom) { return chamfer(part, size, "all"); }
    if (hasTop) { return chamfer(part, size, "top"); }
    if (hasBottom) { return chamfer(part, size, "bottom"); }
    return part;
}

export function fillet(part: Part, radius: number): Part {
    if (radius <= 1e-7 || part.solid === null) { return part; }
    if (part.meta?.kind === "box") {
        const { w, d, h } = part.meta;
        const r = Math.min(radius, w * 0.45, d * 0.45, h * 0.45);
        const segs = Math.max(8, filletSegments() * 2);
        const sph = M().Manifold.sphere(r, segs);
        const hx = w * 0.5 - r, hy = d * 0.5 - r, hz = h * 0.5 - r;
        const corners: Manifold[] = [];
        for (const sx of [-1, 1]) {
            for (const sy of [-1, 1]) {
                for (const sz of [-1, 1]) {
                    corners.push(sph.translate([sx * hx, sy * hy, h * 0.5 + sz * hz]));
                }
            }
        }
        sph.delete();
        const rounded = M().Manifold.hull(corners);
        for (const c of corners) { c.delete(); }
        part.replaceSolid(rounded);
        part.smoothAngle = 60;
        return part;
    }
    return chamfer(part, radius, "all");
}

export function soften(part: Part, _by: number, angle = 30): Part {
    if (part.solid === null) { return part; }
    // Subtle corner softening via Manifold smoothOut + refine(2) when solid is small/simple.
    if (part.solid.numTri() < 200) {
        const smoothed = part.solid.smoothOut(angle, 0.35).refine(2);
        part.replaceSolid(smoothed);
    }
    part.smoothAngle = Math.max(angle, 35);
    return part;
}

/* ---------- 3D CSG Booleans ---------- */

export function cut(target: Part, ...cutters: Part[]): Part {
    if (target.solid === null) { return target; }
    let cur = target.solid;
    for (const c of cutters) {
        if (c.solid !== null) {
            const next = cur.subtract(c.solid);
            cur.delete();
            cur = next;
        }
        c.dispose();
    }
    target.solid = cur;
    target.meta = null;
    target.invalidate();
    return target;
}

export function intersect(a: Part, b: Part): Part {
    if (a.solid === null || b.solid === null) { return a; }
    const res = a.solid.intersect(b.solid);
    a.dispose();
    b.dispose();
    return new Part(a.name, res);
}
