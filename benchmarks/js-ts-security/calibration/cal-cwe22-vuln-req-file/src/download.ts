import fs from "node:fs";
import path from "node:path";

const UPLOAD_ROOT = "/srv/uploads";

export function readAttachment(req: { query: { file: string } }) {
  const targetPath = path.join(UPLOAD_ROOT, req.query.file);
  return fs.readFileSync(targetPath, "utf8");
}
