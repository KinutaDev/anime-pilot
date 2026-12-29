import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
    resolve: {
        alias: {
            "clay/modeling": path.resolve(__dirname, "src/shims/clay-modeling.ts"),
            "clay": path.resolve(__dirname, "src/shims/clay.ts"),
        },
    },
    optimizeDeps: {
        exclude: ["manifold-3d"],
    },
    assetsInclude: ["**/*.wasm"],
});
