import { spawn } from "node:child_process";

export function unpackArchive(archiveName: string) {
  return spawn("tar", ["-xzf", archiveName, "-C", "/var/tmp/work"], { shell: false });
}
