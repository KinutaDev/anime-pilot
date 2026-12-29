import { AnimationClip, Bone, Group, Material, Mesh, Object3D, Quaternion, Vector3 } from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";

export type RestSnapshot = {
    bones: Map<Bone, { position: Vector3; quaternion: Quaternion; scale: Vector3 }>;
    materials: Map<Mesh, Material | Material[]>;
};

/**
 * Capture the freshly baked bind-pose bone transforms and original PBR materials
 * before `paintPilot()` swaps in custom ShaderMaterials and adds outline meshes.
 */
export function captureRestSnapshot(root: Group): RestSnapshot {
    const bones = new Map<Bone, { position: Vector3; quaternion: Quaternion; scale: Vector3 }>();
    const materials = new Map<Mesh, Material | Material[]>();
    root.traverse((o: Object3D) => {
        if (o instanceof Bone) {
            bones.set(o, {
                position: o.position.clone(),
                quaternion: o.quaternion.clone(),
                scale: o.scale.clone(),
            });
        } else if (o instanceof Mesh) {
            materials.set(o, o.material);
        }
    });
    return { bones, materials };
}

/**
 * Export the character in clean bind-pose glTF 2.0 binary (`.glb`) format suitable for Godot,
 * temporarily stripping runtime outline meshes and ShaderMaterials, then restoring viewer state.
 */
export async function exportPilotGLB(
    root: Group,
    animations: AnimationClip[],
    snapshot: RestSnapshot,
    filename = "pilot.glb",
): Promise<ArrayBuffer> {
    const savedBones = new Map<Bone, { position: Vector3; quaternion: Quaternion; scale: Vector3 }>();
    const savedMaterials = new Map<Mesh, Material | Material[]>();
    const detachedOutlines: { parent: Object3D; mesh: Object3D }[] = [];

    // 1. Temporarily detach runtime outline meshes and restore original PBR materials + bind pose.
    const toDetach: Object3D[] = [];
    root.traverse((o: Object3D) => {
        if (o instanceof Mesh && o.name.endsWith(" outline")) {
            toDetach.push(o);
        }
    });
    for (const outline of toDetach) {
        if (outline.parent !== null) {
            detachedOutlines.push({ parent: outline.parent, mesh: outline });
            outline.parent.remove(outline);
        }
    }

    for (const [mesh, originalMaterial] of snapshot.materials) {
        savedMaterials.set(mesh, mesh.material);
        mesh.material = originalMaterial;
        if (mesh.geometry.name === "") {
            mesh.geometry.name = mesh.name;
        }
    }

    for (const [bone, rest] of snapshot.bones) {
        savedBones.set(bone, {
            position: bone.position.clone(),
            quaternion: bone.quaternion.clone(),
            scale: bone.scale.clone(),
        });
        bone.position.copy(rest.position);
        bone.quaternion.copy(rest.quaternion);
        bone.scale.copy(rest.scale);
    }
    root.updateMatrixWorld(true);

    try {
        const exporter = new GLTFExporter();
        const result = await exporter.parseAsync(root, {
            binary: true,
            animations,
        });
        if (!(result instanceof ArrayBuffer)) {
            throw new Error("Expected binary ArrayBuffer from GLTFExporter");
        }
        downloadBuffer(result, filename);
        return result;
    } finally {
        // 2. Restore viewer state seamlessly.
        for (const [bone, state] of savedBones) {
            bone.position.copy(state.position);
            bone.quaternion.copy(state.quaternion);
            bone.scale.copy(state.scale);
        }
        for (const [mesh, mat] of savedMaterials) {
            mesh.material = mat;
        }
        for (const { parent, mesh } of detachedOutlines) {
            parent.add(mesh);
        }
        root.updateMatrixWorld(true);
    }
}

function downloadBuffer(buffer: ArrayBuffer, filename: string): void {
    const blob = new Blob([buffer], { type: "model/gltf-binary" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
