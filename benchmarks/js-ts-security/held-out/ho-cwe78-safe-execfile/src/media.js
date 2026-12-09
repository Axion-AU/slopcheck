import { execFile } from "node:child_process";

export function convertThumbnail(sourceFile, cb) {
  execFile("convert", [sourceFile, "out.png"], { shell: false }, cb);
}
