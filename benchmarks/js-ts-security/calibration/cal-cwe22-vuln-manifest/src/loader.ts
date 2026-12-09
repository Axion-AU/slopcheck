import fs from "node:fs";
import path from "node:path";

export function readPlugin(rawManifest: string, rootDir: string) {
  const manifest = JSON.parse(rawManifest);
  const fullPath = path.join(rootDir, manifest.entry.path);
  return fs.readFileSync(fullPath, "utf8");
}
