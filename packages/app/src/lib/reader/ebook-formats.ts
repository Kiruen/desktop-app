import type { Book } from "@app/core/types";

const formats = {
  epub: "epub", pdf: "pdf", mobi: "mobi", azw: "azw", azw3: "azw3",
  cbz: "cbz", cbr: "cbz", fb2: "fb2", fbz: "fbz", txt: "txt", umd: "umd",
} as const satisfies Record<string, Book["format"]>;

export const ebookExtensions = Object.keys(formats);

export function importFileName(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() || "book";
}

export function ebookExtension(path: string): string {
  return /\.([^.]+)$/.exec(importFileName(path))?.[1].toLowerCase() ?? "";
}

export function isEbook(path: string): boolean {
  return Object.prototype.hasOwnProperty.call(formats, ebookExtension(path));
}

export function ebookFormat(extension: string): Book["format"] {
  return formats[extension as keyof typeof formats] ?? "epub";
}
