import { AnimationClip, Texture, TextureLoader } from "three";
import clearTexUrl from "../../assets/textures/clear.png";
import coatTexUrl from "../../assets/textures/coat.png";
import emblemTexUrl from "../../assets/textures/emblem.png";
import legsTexUrl from "../../assets/textures/legs.png";

/**
 * Browser compatibility shim for Clay Engine's `"clay"` runtime module.
 * Provides cooperative yielding (`task.wait`), animation markers, and texture loading.
 */

const TEXTURE_URLS: Record<string, string> = {
    "assets/textures/clear.png": clearTexUrl,
    "assets/textures/coat.png": coatTexUrl,
    "assets/textures/legs.png": legsTexUrl,
    "assets/textures/emblem.png": emblemTexUrl,
};

const loader = new TextureLoader();
const textureCache = new Map<string, Texture>();

/** Preload all character textures before first render to avoid pop-in. */
export async function preloadTextures(): Promise<void> {
    await Promise.all(
        Object.entries(TEXTURE_URLS).map(async ([key, url]) => {
            if (textureCache.has(key)) { return; }
            const tex = await loader.loadAsync(url);
            textureCache.set(key, tex);
        }),
    );
}

export const assets = {
    texture(path: string): Texture {
        const cached = textureCache.get(path);
        if (cached !== undefined) { return cached; }
        const url = TEXTURE_URLS[path] ?? path;
        const tex = loader.load(url);
        textureCache.set(path, tex);
        return tex;
    },
};

let lastYield = performance.now();
const SLICE_MS = 16;

export const task = {
    /** Yield back to the browser event loop only when the current frame budget is exceeded. */
    async wait(): Promise<void> {
        const now = performance.now();
        if (now - lastYield >= SLICE_MS) {
            await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
            lastYield = performance.now();
        }
    },
};

export type AnimationMarker = { name: string; time: number };

const clipMarkers = new WeakMap<AnimationClip, AnimationMarker[]>();

/** Attach animation event markers to a Three.js AnimationClip. */
export function setAnimationMarkers(clip: AnimationClip, markers: AnimationMarker[]): void {
    clipMarkers.set(clip, markers);
}

/** Read animation event markers attached via `setAnimationMarkers`. */
export function getAnimationMarkers(clip: AnimationClip): AnimationMarker[] {
    return clipMarkers.get(clip) ?? [];
}
