import { Matrix4, MeshStandardMaterial, Skeleton, SkinnedMesh } from "three";
import { task } from "clay";
import * as s from "clay/modeling";
import { skeleton } from "./bones";
import { buildCoat, coatChains } from "./coat";
import { figureOf } from "./figure";
import { buildHair, hairChains } from "./hair";
import { buildHead, shadeFace } from "./head";
import { buildPistol } from "./holster";
import { buildLegs } from "./legs";
import { pilotClips } from "./moves";
import { HEAD, buildRig, kneeChains } from "./rig";
import { Sculpt } from "./sculpt";
import { shadeIn } from "./shade";
import { buildTorso } from "./torso";

/** The parts to build. Leave some out for a quick bake while working on one. */
const PARTS = ["torso", "legs", "coat", "head", "hair"];

export type BakeOptions = {
    /** Skip contact AO raycasting (`shadeIn`) for faster preview bakes. */
    fast?: boolean;
    /** Optional progress callback for browser loading UI. */
    onProgress?: (stage: string, fraction: number) => void;
};

/** The pilot: her bones, the parts that hang on them, and her clips. */
export default async function bake(options?: BakeOptions): Promise<s.ModelWithAnimations> {
    const report = options?.onProgress ?? (() => {});
    const fast = options?.fast === true;
    s.units("m");
    report("スケルトン・リグ構築中…", 0.05);
    const { root, bones } = skeleton();
    const rig = buildRig(root, bones, [...coatChains(), ...hairChains(), ...kneeChains()]), fig = figureOf(rig);
    const torso = new Sculpt(rig.segments), legs = new Sculpt(rig.segments), coat = new Sculpt(rig.segments), face = new Sculpt(rig.segments), hair = new Sculpt(rig.segments), pistol = new Sculpt(rig.segments);
    if (PARTS.includes("torso")) { report("胴体・手・ハーネス生成中…", 0.14); await buildTorso(rig, fig, torso); }
    if (PARTS.includes("legs")) { report("ズボン・ベルト・ブーツ・ホルスター生成中…", 0.30); await buildLegs(rig, fig, legs); await buildPistol(rig, fig, pistol); }
    if (PARTS.includes("coat")) { report("コート生成中…", 0.48); await buildCoat(rig, fig, coat); }
    if (PARTS.includes("head")) { report("頭部・顔メッシュ生成中…", 0.60); await buildHead(rig, face); }
    if (PARTS.includes("hair")) { report("髪の毛生成中…", 0.70); await buildHair(rig, hair); }
    if (PARTS.includes("head") && PARTS.includes("hair")) { report("前髪シャドウ投影中…", 0.78); await shadeFace(face, hair); }
    // Her face stays clear: shade on it reads as dirt.
    if (!fast) {
        report("接触アンビエントオクルージョン計算中…", 0.82);
        await shadeIn([{ sculpt: coat, power: 1 }, { sculpt: legs, power: 0.8 }, { sculpt: torso, power: 0.8 }], [{ sculpt: coat, power: 1 }, { sculpt: torso, power: 1 }, { sculpt: legs, power: 1 }, { sculpt: hair, power: 0.6 }]);
    }

    report("スキニングメッシュ組み立て中…", 0.90);
    const joints = new Skeleton(rig.joints, rig.inverses), parts: [string, Sculpt][] = [["Torso", torso], ["Legs", legs], ["Coat", coat], ["Face", face], ["Hair", hair], ["Pistol", pistol]];
    for (const [name, sculpt] of parts) {
        if (sculpt.triangles === 0) { continue; }
        const material = new MeshStandardMaterial({ vertexColors: true });
        material.name = name;
        const mesh = new SkinnedMesh(sculpt.geometry(true), material);
        mesh.name = name;
        root.add(mesh);
        mesh.bind(joints, new Matrix4());
        console.log(name, sculpt.triangles);
        await task.wait();
    }
    rig.bones.get("Head")!.scale.setScalar(HEAD);
    root.name = "Pilot";
    report("アニメーションクリップ生成中…", 0.95);
    const animations = await pilotClips(rig);
    report("完了", 1.0);
    return { root, animations };
}
