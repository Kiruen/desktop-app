import { readFileSync, writeFileSync } from "node:fs";

const files = [
  { path: "packages/app/src-tauri/tauri.conf.json", field: /("version":\s*")([^"]+)(")/g },
  { path: "packages/app/package.json", field: /("version":\s*")([^"]+)(")/g },
  { path: "packages/app/src-tauri/Cargo.toml", field: /(\[package\]\s+name = "app"\s+version = ")([^"]+)(")/g },
  { path: "packages/app/src-tauri/Cargo.lock", field: /(\[\[package\]\]\s+name = "app"\s+version = ")([^"]+)(")/g },
];
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const manifests = files.map(({ path, field }) => {
  const file = new URL(`../${path}`, import.meta.url);
  const contents = readFileSync(file, "utf8");
  const matches = [...contents.matchAll(field)];
  if (matches.length !== 1) throw new Error(`Expected exactly one app version in ${path}`);
  return { file, contents, field, version: matches[0][2] };
});

const version = manifests[0].version;
if (!versionPattern.test(version) || manifests.some((manifest) => manifest.version !== version)) {
  throw new Error("The application manifests must agree on a stable major.minor.patch version.");
}

const [operation = "check", extra] = process.argv.slice(2);
if (extra !== undefined || !["check", "major", "minor", "patch"].includes(operation)) {
  throw new Error("Usage: node scripts/version.mjs [check|major|minor|patch]");
}
if (operation === "check") {
  console.log(version);
} else {
  const index = ["major", "minor", "patch"].indexOf(operation);
  const next = version.split(".").map((part, position) => {
    if (position < index) return part;
    if (position === index) return String(BigInt(part) + 1n);
    return "0";
  }).join(".");
  for (const { file, contents, field } of manifests) {
    writeFileSync(file, contents.replace(field, (_match, prefix, _version, suffix) => prefix + next + suffix));
  }
  console.log(next);
}
