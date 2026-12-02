/**
 * Proxy re-export — actual implementation lives in @app/core/rag
 */
export {
  search,
  configureSearch,
  invalidateChunkCache,
  clearChunkCache,
} from "@app/core/rag/search";
