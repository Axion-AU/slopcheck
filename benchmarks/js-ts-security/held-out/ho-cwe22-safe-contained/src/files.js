import path from "node:path";

const EXPORT_DIR = "/var/app/exports";

export function serveExport(req, res) {
  const diskPath = path.resolve(EXPORT_DIR, req.params.filename);
  if (path.relative(EXPORT_DIR, diskPath).startsWith("..")) {
    return res.status(403).end();
  }
  return res.sendFile(diskPath);
}
