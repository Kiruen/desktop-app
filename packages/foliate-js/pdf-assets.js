/** Point the PDF.js API and its document support data at the same packaged version. */
export function configurePdfAssets(pdfjs) {
  const base = new URL("/pdf-assets/" + pdfjs.version + "/", document.baseURI);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("build/pdf.worker.min.mjs", base).href;

  return {
    useWorkerFetch: false,
    isEvalSupported: false,
    cMapUrl: new URL("cmaps/", base).href,
    cMapPacked: true,
    standardFontDataUrl: new URL("standard_fonts/", base).href,
    iccUrl: new URL("iccs/", base).href,
    wasmUrl: new URL("wasm/", base).href,
  };
}
