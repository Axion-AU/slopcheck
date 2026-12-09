import { execSync } from "node:child_process";

export function cloneRepository(repoUrl: string, dest: string) {
  return execSync(`git clone --depth 1 ${repoUrl} ${dest}`, { encoding: "utf8" });
}
