import "./polyfills";
import { i18nReady } from "@app/core/i18n";
import { initI18nLanguage } from "@app/core/i18n";
/**
 * Entry point — mount React app + beforeunload protection
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/globals.css";
import "./styles/mobile.css";
import { setEmbeddingWorkerFactory, setStreamingFetch } from "@app/core/ai";
import { onLibraryChanged } from "@app/core/events/library-events";
import {
  EmbeddingService,
  clearSearchConfiguration,
  configureSearch,
  createBuiltinEmbeddingService,
  normalizeEmbeddingEndpoint,
  setVectorDB,
} from "@app/core/rag";
import { setPlatformService } from "@app/core/services";
import { setTheme as setTauriTheme } from "@tauri-apps/api/app";
import { desktopAIFetch } from "./lib/ai/local-fetch";
import { shouldSuppressNativeContextMenu } from "./lib/environment";
import { TauriPlatformService } from "./lib/platform/tauri-platform-service";
import { registerDesktopFallbackContentProvider } from "./lib/rag/fallback-content-provider";
import { syncLegacyDesktopLibraryRootConfig } from "./lib/storage/desktop-library-root";
import { TauriVectorDB } from "./lib/tauri-vector-db";
import { useLibraryStore } from "./stores/library-store";
import { flushAllWrites } from "./stores/persist";
import { useVectorModelStore } from "./stores/vector-model-store";

// Suppress the WebView's native context menu in production builds; dev keeps
// it so the native menu (Inspect Element etc.) stays available for debugging.
// Editable areas get a slim custom menu (Undo/Cut/Copy/Paste/Select All) from
// the ContextMenu component; the reader's sandboxed iframe is handled
// separately in registerIframeEventHandlers. Without this, the OS/WebView2
// default menu (Inspect etc.) pops up over the app.
if (shouldSuppressNativeContextMenu) {
  document.addEventListener("contextmenu", (event) => event.preventDefault(), true);
}

// Keep the WebView color scheme in sync with the app theme so book CSS that
// relies on light-dark() / @media(prefers-color-scheme) follows the app theme
// instead of the OS scheme (e.g. sepia maps to a light scheme, so borders/text
// in light-mode colors stay visible instead of the OS dark-mode colors).
function syncSystemTheme() {
  const theme = document.documentElement.getAttribute("data-theme");
  void setTauriTheme(theme === "dark" ? "dark" : "light").catch(() => {});
}
new MutationObserver(syncSystemTheme).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["data-theme"],
});

// Register platform service before any database/core operations
const tauriPlatform = new TauriPlatformService();
tauriPlatform.initSync().catch(console.error);
setPlatformService(tauriPlatform);
registerDesktopFallbackContentProvider();

// Set desktop fetch for AI requests (avoids CORS and local Ollama 403 Origin/proxy issues)
setStreamingFetch(desktopAIFetch);

// Register embedding worker factory for Vite/Tauri
// Must use `new URL(...)` + explicit `{ type: "module" }` so that
// import.meta.url is available inside the worker (needed by @huggingface/transformers / onnxruntime-web)
setEmbeddingWorkerFactory(
  () =>
    new Worker(new URL("@app/core/ai/embedding-worker", import.meta.url), { type: "module" }),
);

/**
 * The vectorization pipeline configures its embedding source independently from
 * search. Keep the query-side service aligned with the active vector-model setting
 * so Reader Agent ragSearch can generate query embeddings as well.
 */
function configureRagSearchFromVectorModelStore(): void {
  const state = useVectorModelStore.getState();
  if (!state.vectorModelEnabled) {
    clearSearchConfiguration();
    return;
  }

  if (state.vectorModelMode === "builtin" && state.selectedBuiltinModelId) {
    configureSearch(createBuiltinEmbeddingService(state.selectedBuiltinModelId));
    return;
  }

  const remoteModel = state.getSelectedVectorModel();
  if (state.vectorModelMode === "remote" && remoteModel) {
    configureSearch(
      new EmbeddingService({
        model: {
          id: remoteModel.modelId,
          name: remoteModel.name || remoteModel.modelId,
          dimensions: remoteModel.dimension ?? 0,
          maxTokens: 8192,
          provider: "openai",
        },
        apiKey: remoteModel.apiKey || "local",
        baseUrl: remoteModel.url,
      }),
      {
        kind: "remote",
        modelId: remoteModel.modelId,
        endpoint: normalizeEmbeddingEndpoint(remoteModel.url),
        dimensions: remoteModel.dimension ?? 0,
      },
    );
    return;
  }

  clearSearchConfiguration();
}

configureRagSearchFromVectorModelStore();
useVectorModelStore.subscribe(configureRagSearchFromVectorModelStore);

// Set vector database reference (initialized in Rust setup)
const tauriVectorDB = new TauriVectorDB();
setVectorDB(tauriVectorDB);
console.log("[VectorDB] TauriVectorDB reference set");

const desktopDataRootReady = syncLegacyDesktopLibraryRootConfig().catch(console.error);

// Ensure i18n is fully initialized before rendering
i18nReady.then(() => {
  desktopDataRootReady.catch(console.error);

  // Restore saved theme from localStorage
  const savedTheme = localStorage.getItem("app-theme");
  if (savedTheme === "system") {
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.setAttribute("data-theme", prefersDark ? "dark" : "light");
  } else if (savedTheme && ["light", "dark", "sepia"].includes(savedTheme)) {
    document.documentElement.setAttribute("data-theme", savedTheme);
  } else {
    // Default to sepia theme
    document.documentElement.setAttribute("data-theme", "sepia");
  }

  // Apply the restored theme to the WebView color scheme (observer above also
  // keeps it in sync on any later theme switch).
  syncSystemTheme();

  // Restore saved language from platform KV storage
  initI18nLanguage().catch(console.error);

  // Flush pending state writes before window closes
  window.addEventListener("beforeunload", () => {
    flushAllWrites();
  });

  // Initialize database and load books
  desktopDataRootReady.then(() => {
    useLibraryStore.getState().loadBooks();
  });

  // Refresh library store when AI tools modify books/tags
  onLibraryChanged((deletedTags) => useLibraryStore.getState().loadBooks(deletedTags));

  // Fire-and-forget: preload foliate-js core modules so they're cached for later use
  import("foliate-js/view.js").catch(() => {});
  import("foliate-js/paginator.js").catch(() => {});

  const rootElement = document.getElementById("root");
  if (!rootElement) {
    throw new Error("Root element not found");
  }

  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
