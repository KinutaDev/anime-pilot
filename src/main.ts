import {
    AnimationAction,
    AnimationClip,
    AnimationMixer,
    Bone,
    Color,
    DirectionalLight,
    Fog,
    Group,
    HemisphereLight,
    LinearToneMapping,
    Mesh,
    MeshStandardMaterial,
    Object3D,
    PCFShadowMap,
    PerspectiveCamera,
    PlaneGeometry,
    Scene,
    Vector3,
    WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GAITS } from "../models/gaits";
import bake from "../models/pilot";
import { RestSnapshot, captureRestSnapshot, exportPilotGLB } from "./export/glb";
import { Face } from "./player/face";
import { Knees } from "./player/knees";
import { paintPilot } from "./player/look";
import { Limb, Springs } from "./player/springs";
import { updateToon } from "./player/toon";
import { preloadTextures } from "./shims/clay";
import { initModeling } from "./shims/clay-modeling";
import { KEY } from "./world/light";

/* ---------- Scene, Renderer, Camera & OrbitControls ---------- */

const container = document.getElementById("app")!;
const scene = new Scene();
scene.background = new Color(0xc6c9d0);
scene.fog = new Fog(0xc6c9d0, 6, 26);

const renderer = new WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = PCFShadowMap;
renderer.toneMapping = LinearToneMapping;
container.appendChild(renderer.domElement);

const sun = new DirectionalLight(0xffffff, 2.2);
sun.position.copy(KEY).multiplyScalar(8);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.02;
sun.shadow.radius = 6;
sun.shadow.camera.left = -2;
sun.shadow.camera.right = 2;
sun.shadow.camera.top = 2;
sun.shadow.camera.bottom = -2;
scene.add(sun);
scene.add(new HemisphereLight(0xffffff, 0x8a8a90, 1.2));

const floor = new Mesh(
    new PlaneGeometry(200, 200),
    new MeshStandardMaterial({ color: 0xb4b7bf, roughness: 1 }),
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

const camera = new PerspectiveCamera(28, window.innerWidth / window.innerHeight, 0.05, 200);
scene.add(camera);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 0.45;
controls.maxDistance = 12;
controls.maxPolarAngle = Math.PI * 0.495;
controls.autoRotate = false;
controls.autoRotateSpeed = 1.6;

function resetCamera(): void {
    const far = 4.3, turn = 0.45, up = 0.06;
    camera.position.set(
        Math.sin(turn) * Math.cos(up) * far,
        0.88 + Math.sin(up) * far,
        Math.cos(turn) * Math.cos(up) * far,
    );
    controls.target.set(0, 0.88, 0);
    controls.update();
}
resetCamera();

window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

/* ---------- HUD Elements ---------- */

const elLoading = document.getElementById("loading")!;
const elStage = document.getElementById("loading-stage")!;
const elFill = document.getElementById("loading-fill")!;
const elBadge = document.getElementById("quality-badge")!;
const elBtnPreview = document.getElementById("btn-preview") as HTMLButtonElement;
const elBtnFull = document.getElementById("btn-full") as HTMLButtonElement;
const elClipSelect = document.getElementById("clip-select") as HTMLSelectElement;
const elAutoOrbit = document.getElementById("auto-orbit") as HTMLInputElement;
const elBtnResetCam = document.getElementById("btn-reset-cam") as HTMLButtonElement;
const elBtnExport = document.getElementById("btn-export-glb") as HTMLButtonElement;
const elStatsTri = document.getElementById("stats-tri")!;
const elStatsTime = document.getElementById("stats-time")!;

/* ---------- Active Character State ---------- */

type ClipEntry = { name: string; action: AnimationAction; speed: number };

type PilotSession = {
    root: Group;
    animations: AnimationClip[];
    snapshot: RestSnapshot;
    face: Face;
    knees: Knees;
    springs: Springs;
    pelvis: Object3D;
    mixer: AnimationMixer;
    clips: ClipEntry[];
    paces: number[];
    activeIndex: number;
};

let active: PilotSession | null = null;
let baking = false;

function disposeSession(session: PilotSession): void {
    session.mixer.stopAllAction();
    scene.remove(session.root);
    session.root.traverse((o: Object3D) => {
        if (o instanceof Mesh) {
            o.geometry.dispose();
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            for (const m of mats) {
                if (m.name !== "" || m.type === "ShaderMaterial") {
                    // Shared ink materials are global singletons in toon.ts; skip disposing those.
                    if (o.name.endsWith(" outline")) { continue; }
                    m.dispose();
                }
            }
        }
    });
}

function getBone(model: Object3D, name: string): Object3D {
    const o = model.getObjectByName(name);
    if (o === undefined || o === null) { throw new Error("no " + name); }
    return o;
}

function findChains(model: Object3D, prefix: string): string[] {
    const out: string[] = [];
    model.traverse((o: Object3D): void => {
        if (o instanceof Bone && o.name.startsWith(prefix) && o.name.endsWith("_0")) {
            out.push(o.name.slice(0, -2));
        }
    });
    return out;
}

function selectClip(index: number): void {
    if (active === null || index < 0 || index >= active.clips.length) { return; }
    if (index === active.activeIndex) { return; }
    const prev = active.clips[active.activeIndex].action;
    const next = active.clips[index].action;
    prev.fadeOut(0.3);
    next.reset().fadeIn(0.3).play();
    active.activeIndex = index;
    elClipSelect.value = String(index);
}

function stepPace(delta: number): void {
    if (active === null || active.paces.length === 0) { return; }
    const pos = active.paces.indexOf(active.activeIndex);
    const nextPos = pos < 0 ? 0 : (pos + delta + active.paces.length) % active.paces.length;
    selectClip(active.paces[nextPos]);
}

function setLoading(visible: boolean, stage = "", fraction = 0): void {
    elLoading.classList.toggle("hidden", !visible);
    if (stage !== "") { elStage.textContent = stage; }
    elFill.style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
}

async function loadPilot(fast: boolean): Promise<void> {
    if (baking) { return; }
    baking = true;
    elBtnPreview.disabled = true;
    elBtnFull.disabled = true;
    elBtnExport.disabled = true;
    elClipSelect.disabled = true;
    elBtnPreview.classList.toggle("active", fast);
    elBtnFull.classList.toggle("active", !fast);
    elBadge.textContent = fast ? "Preview" : "Full AO";

    setLoading(true, "WASM・テクスチャ準備中…", 0.02);
    const t0 = performance.now();

    try {
        await Promise.all([initModeling(), preloadTextures()]);
        if (active !== null) {
            disposeSession(active);
            active = null;
        }
        speed.set(0, 0, 0);

        const { root, animations } = await bake({
            fast,
            onProgress: (stage, fraction) => { setLoading(true, stage, fraction); },
        });

        // Capture pristine bind pose & PBR materials before painting for Godot GLB export.
        const snapshot = captureRestSnapshot(root);

        let totalTriangles = 0;
        root.traverse((o: Object3D) => {
            if (o instanceof Mesh && o.geometry.index !== null) {
                totalTriangles += o.geometry.index.count / 3;
            }
        });

        scene.add(root);
        const limb = (a: string, b: string, r: number, tip: number): Limb => ({
            a: getBone(root, a),
            b: getBone(root, b),
            r,
            tip,
        });

        // Must be constructed while she still stands in her built pose.
        const { face } = paintPilot(root);
        const knees = new Knees(root);
        const locks = ["hair7", "hair8"];
        const springs = new Springs(
            root,
            [
                {
                    chains: findChains(root, "coat"),
                    stiff: 15, loose: 9, damping: 0.50, air: 1.15, inertia: 0.29, weight: 5, limit: 0.19, clear: 0.026, open: true,
                    inside: [
                        limb("thigh_l", "calf_l", 0.080, 0.062),
                        limb("thigh_r", "calf_r", 0.080, 0.062),
                        limb("calf_l", "foot_l", 0.066, 0.059),
                        limb("calf_r", "foot_r", 0.066, 0.059),
                    ],
                },
                {
                    chains: findChains(root, "hair").filter((n: string) => !locks.includes(n)),
                    stiff: 17, loose: 9, damping: 0.60, air: 1.35, inertia: 0.32, weight: 18, limit: 0.26,
                    guide: { depth: [-0.142, -0.196, -0.176, -0.148] },
                },
                {
                    chains: locks,
                    stiff: 25, loose: 15, damping: 0.68, air: 0.78, inertia: 0.15, weight: 6, limit: 0.19,
                    lies: { on: getBone(root, "Torso") as Mesh, hold: [0.15, 0.70, 1, 1], loose: [0.014, 0.008, 0.006, 0.006], aside: [0.030, 0.022, 0.018, 0.018] },
                },
            ],
            getBone(root, "spine_03"),
        );

        const speedByName = new Map<string, number>([["Idle_Loop", 0]]);
        for (const g of GAITS) { speedByName.set(g.name, g.speed); }

        const mixer = new AnimationMixer(root);
        const clips: ClipEntry[] = animations.map((clip) => ({
            name: clip.name,
            action: mixer.clipAction(clip),
            speed: speedByName.get(clip.name) ?? 0,
        }));

        const paceNames = ["Idle_Loop", ...GAITS.map((g) => g.name)];
        const paces = paceNames
            .map((name) => clips.findIndex((c) => c.name === name))
            .filter((idx) => idx >= 0);

        const initialIdx = paces[2] ?? paces[0] ?? 0;
        if (clips[initialIdx] !== undefined) {
            clips[initialIdx].action.play();
        }

        elClipSelect.innerHTML = "";
        clips.forEach((c, i) => {
            const opt = document.createElement("option");
            opt.value = String(i);
            opt.textContent = c.speed > 0 ? `${c.name} (${c.speed.toFixed(1)} m/s)` : c.name;
            elClipSelect.appendChild(opt);
        });
        elClipSelect.value = String(initialIdx);

        active = {
            root,
            animations,
            snapshot,
            face,
            knees,
            springs,
            pelvis: getBone(root, "pelvis"),
            mixer,
            clips,
            paces,
            activeIndex: initialIdx,
        };

        const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
        elStatsTri.textContent = `Triangles: ${Math.round(totalTriangles).toLocaleString()}`;
        elStatsTime.textContent = `Bake time: ${elapsed}s (${fast ? "Preview" : "Full AO"})`;
    } catch (err) {
        console.error("Failed to bake pilot:", err);
        elStage.textContent = `エラー: ${err instanceof Error ? err.message : String(err)}`;
        return;
    } finally {
        baking = false;
        elBtnPreview.disabled = false;
        elBtnFull.disabled = false;
        elBtnExport.disabled = active === null;
        elClipSelect.disabled = active === null;
    }

    setLoading(false);
}

/* ---------- UI Events ---------- */

elBtnPreview.addEventListener("click", () => { void loadPilot(true); });
elBtnFull.addEventListener("click", () => { void loadPilot(false); });
elClipSelect.addEventListener("change", () => { selectClip(Number(elClipSelect.value)); });
elAutoOrbit.addEventListener("change", () => { controls.autoRotate = elAutoOrbit.checked; });
elBtnResetCam.addEventListener("click", () => { resetCamera(); });

elBtnExport.addEventListener("click", async () => {
    if (active === null) { return; }
    elBtnExport.disabled = true;
    const prevLabel = elBtnExport.textContent;
    elBtnExport.textContent = "書き出し中…";
    try {
        await exportPilotGLB(active.root, active.animations, active.snapshot, "pilot.glb");
    } catch (err) {
        console.error("GLB export failed:", err);
        alert(`GLB 書き出しに失敗しました: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
        elBtnExport.textContent = prevLabel;
        elBtnExport.disabled = false;
    }
});

window.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) { return; }
    if (e.key === "ArrowRight") { stepPace(1); }
    if (e.key === "ArrowLeft") { stepPace(-1); }
});

/* ---------- Render Loop ---------- */

const from = new Vector3();
const speed = new Vector3();
let clock = 0;
let lastTime = performance.now();

function frame(now: number): void {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0.0001, (now - lastTime) / 1000));
    lastTime = now;
    clock += dt;

    controls.update();
    camera.updateMatrixWorld(true);

    if (active !== null) {
        active.mixer.update(dt);
        active.root.updateMatrixWorld(true);
        active.knees.update();
        const targetSpeed = active.clips[active.activeIndex]?.speed ?? 0;
        speed.z += (targetSpeed - speed.z) * (1 - Math.exp(-5 * dt));
        active.springs.update(active.pelvis.getWorldPosition(from), speed, 0, clock, dt);
        active.face.update(camera, dt);
        updateToon(camera);
    }

    renderer.render(scene, camera);
}

requestAnimationFrame(frame);
void loadPilot(true);
