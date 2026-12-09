import { exec } from "node:child_process";

export function convertThumbnail(sourceFile, cb) {
  exec("convert " + sourceFile + " out.png", cb);
}
