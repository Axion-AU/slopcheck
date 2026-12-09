import { execFileSync } from "node:child_process";

export function cloneRepository(repoUrl: string, dest: string) {
  return execFileSync("git", ["clone", "--depth", "1", "--", repoUrl, dest], {
    encoding: "utf8",
    shell: false,
  });
}
