/* Shared subprocess helper for open-source CLI scanner adapters.
 *
 * Enforces explicit timeouts, captures non-zero "findings present" exit codes
 * cleanly, resolves project-local node_modules binaries or system binaries,
 * and ensures failed/missing tools report explicit error states.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export function resolveBin(name) {
  const localBin = resolve("node_modules/.bin", name);
  if (existsSync(localBin)) return localBin;
  return name;
}

export function runProcess(cmd, args, { cwd, env, timeoutMs = 45000, allowedExitCodes = [0], maxBuffer = 16 * 1024 * 1024 } = {}) {
  const started = Date.now();
  return new Promise((resolveRun) => {
    execFile(cmd, args, { cwd, env, timeout: timeoutMs, maxBuffer }, (error, stdout, stderr) => {
      const durationMs = Date.now() - started;
      const code = error && typeof error.code === "number" ? error.code : error ? null : 0;
      const enoent = Boolean(error && error.code === "ENOENT");
      const timedOut = Boolean(error && error.killed);
      const ok = !enoent && !timedOut && (code === 0 || (code !== null && allowedExitCodes.includes(code)));
      resolveRun({
        ok,
        enoent,
        timedOut,
        exitCode: code,
        durationMs,
        stdout: String(stdout || ""),
        stderr: String(stderr || ""),
        errorMessage: error ? String(error.message || error.code || "execution failed") : null,
      });
    });
  });
}

export async function probeVersion(cmd, args = ["--version"]) {
  const res = await runProcess(cmd, args, { timeoutMs: 5000, allowedExitCodes: [0] });
  if (res.enoent || !res.ok) return null;
  const line = (res.stdout || res.stderr).trim().split(/\r?\n/)[0] || "unknown";
  return line.replace(/^Version:\s*/i, "").trim();
}
