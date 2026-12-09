import path from "node:path";

const EXPORT_DIR = "/var/app/exports";

export function serveExport(req, res) {
  const diskPath = path.join(EXPORT_DIR, req.params.filename);
  res.sendFile(diskPath);
}
