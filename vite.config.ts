import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

function copyRuntimeAssetsPlugin(): Plugin {
  return {
    name: "copy-ort-and-css",
    closeBundle() {
      const distDir = resolve(__dirname, "dist");
      const ortSrc = resolve(__dirname, "node_modules/onnxruntime-web/dist");
      const ortDst = resolve(distDir, "ort");

      if (existsSync(ortSrc)) {
        mkdirSync(ortDst, { recursive: true });
        for (const name of readdirSync(ortSrc)) {
          if (
            name.endsWith(".wasm") ||
            (name.startsWith("ort-wasm") && name.endsWith(".mjs"))
          ) {
            copyFileSync(resolve(ortSrc, name), resolve(ortDst, name));
          }
        }
      }

      const contentCssSrc = resolve(__dirname, "src/content/content.css");
      if (existsSync(contentCssSrc)) {
        copyFileSync(contentCssSrc, resolve(distDir, "content.css"));
      }

      // 运行时统一走 dist/ort/，清理 Vite 重复打进 dist/assets/ 的 ort-wasm*.wasm
      const assetsDir = resolve(distDir, "assets");
      if (existsSync(assetsDir)) {
        for (const name of readdirSync(assetsDir)) {
          if (name.startsWith("ort-wasm") && name.endsWith(".wasm")) {
            rmSync(resolve(assetsDir, name), { force: true });
          }
        }
      }
    },
  };
}

export default defineConfig({
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
    rollupOptions: {
      input: {
        popup: resolve(__dirname, "popup.html"),
        offscreen: resolve(__dirname, "offscreen.html"),
        background: resolve(__dirname, "src/background/index.ts"),
      },
      output: {
        entryFileNames: (chunk) => {
          if (chunk.name === "background") return "background.js";
          return "assets/[name]-[hash].js";
        },
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
  plugins: [copyRuntimeAssetsPlugin()],
});
