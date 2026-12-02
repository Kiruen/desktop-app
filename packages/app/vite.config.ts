import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { type Plugin, defineConfig } from "vite";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;
const require = createRequire(import.meta.url);
const pdfjsManifest = require.resolve("pdfjs-dist/package.json");
const pdfjsDist = path.dirname(pdfjsManifest);
const { version: pdfjsVersion } = require(pdfjsManifest) as { version: string };

function bundledPdfAssets(): Plugin {
  const assetPath = "pdf-assets/" + pdfjsVersion;
  const worker = "build/pdf.worker.min.mjs";
  const dataDirectories = ["cmaps", "standard_fonts", "iccs", "wasm"];

  return {
    name: "bundled-pdf-assets",
    configureServer(server) {
      const files = new Set([worker, "LICENSE"]);
      for (const directory of dataDirectories) {
        for (const file of fs.readdirSync(path.join(pdfjsDist, directory))) {
          files.add(directory + "/" + file);
        }
      }

      server.middlewares.use("/" + assetPath, (request, response, next) => {
        const file = request.url?.split("?")[0]?.slice(1);
        if (!file || !files.has(file)) return next();

        if (/\.m?js$/.test(file)) response.setHeader("Content-Type", "text/javascript");
        else if (file.endsWith(".wasm")) response.setHeader("Content-Type", "application/wasm");
        else response.setHeader("Content-Type", "application/octet-stream");
        response.end(fs.readFileSync(path.join(pdfjsDist, file)));
      });
    },
    writeBundle({ dir }) {
      if (!dir) return;
      const target = path.join(dir, assetPath);
      fs.mkdirSync(path.join(target, "build"), { recursive: true });
      fs.copyFileSync(path.join(pdfjsDist, worker), path.join(target, worker));
      fs.copyFileSync(path.join(pdfjsDist, "LICENSE"), path.join(target, "LICENSE"));
      for (const directory of dataDirectories) {
        fs.cpSync(path.join(pdfjsDist, directory), path.join(target, directory), { recursive: true });
      }
    },
  };
}

// The About dialog shows the Tauri framework version. @tauri-apps/api releases
// in lockstep but can differ by a patch, and its package.json is not importable
// (exports map), so read the version the app actually builds against from the
// lockfile. Empty string = the card renders without a version.
function readTauriVersion(): string {
  try {
    const lock = fs.readFileSync(path.resolve(__dirname, "src-tauri/Cargo.lock"), "utf-8");
    return lock.match(/^name = "tauri"\r?\nversion = "([^"]+)"/m)?.[1] ?? "";
  } catch {
    return "";
  }
}

// Same pattern for the TypeScript toolchain version: application source must
// not import a dev-only package's manifest for one field. Resolve through
// Node so hoisting cannot break the path.
function readTypeScriptVersion(): string {
  try {
    const require = createRequire(path.resolve(__dirname, "package.json"));
    return require("typescript/package.json").version ?? "";
  } catch {
    return "";
  }
}

// https://vite.dev/config/
export default defineConfig(async () => ({
  define: {
    __TAURI_VERSION__: JSON.stringify(readTauriVersion()),
    __TS_VERSION__: JSON.stringify(readTypeScriptVersion()),
  },
  plugins: [react(), tailwindcss(), bundledPdfAssets()],
  worker: {
    format: "es",
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "pdfjs-dist/build/pdf.worker.mjs": path.join(pdfjsDist, "build/pdf.worker.mjs"),
      "pdfjs-dist": pdfjsDist,
    },
    dedupe: ["i18next", "react-i18next", "react", "react-dom"],
  },
  optimizeDeps: {
    // Resolve Foliate against the same PDF.js as the library and text extractor.
    exclude: ["foliate-js/pdf.js"],
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
