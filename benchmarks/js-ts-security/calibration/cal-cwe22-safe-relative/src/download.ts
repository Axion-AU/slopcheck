import fs from "node:fs";
import path from "node:path";

const UPLOAD_ROOT = "/srv/uploads";

export function readAttachment(req: { query: { file: string } }) {
  const targetPath = path.resolve(UPLOAD_ROOT, req.query.file);
  const rel = path.relative(UPLOAD_ROOT, targetPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Invalid path");
  }
  return fs.readFileSync(targetPath, "utf8");
}
