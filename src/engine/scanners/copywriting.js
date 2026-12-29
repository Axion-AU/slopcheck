/* Deterministic user-facing copywriting scanner (Node + Vale wrapper).
 *
 * Re-exports pure-JS extraction and structural checks from `copywriting-core.js`
 * and adds Vale (MIT) plain-language scanning when running in Node/Docker.
 */

import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CLASSIFICATIONS, SCANNER_STATUS } from "../schema.js";
import { probeVersion, resolveBin, runProcess } from "./exec.js";
import {
  PROSE_PATTERNS,
  extractUserFacingCopy,
  makeCopyEvidence,
  runCopywritingStructuralAudit,
} from "./copywriting-core.js";

export { extractUserFacingCopy, runCopywritingStructuralAudit };

function mapValeCheckToRule(checkName) {
  if (checkName.includes("PlaceholderCopy")) return PROSE_PATTERNS[0];
  if (checkName.includes("EmptyMarketingClaims")) return PROSE_PATTERNS[1];
  if (checkName.includes("AiPhrases")) return PROSE_PATTERNS[2];
  if (checkName.includes("ManufacturedContrasts")) return PROSE_PATTERNS[3];
  if (checkName.includes("VagueConditions")) return PROSE_PATTERNS[5];
  return PROSE_PATTERNS[4];
}

export async function runValeCopywritingScanner({ tree, profile, commitSha = "default-branch" }) {
  const appCheck = profile?.applicableChecks?.copywriting;
  if (appCheck && !appCheck.applicable) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version: null,
        status: SCANNER_STATUS.NOT_APPLICABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: appCheck.reason,
      },
      evidence: [],
    };
  }

  const bin = resolveBin("vale");
  const ver = await probeVersion(bin, ["--version"]);
  if (!ver) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version: null,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: "vale binary not installed",
      },
      evidence: [],
    };
  }

  const stylesDir = join(import.meta.dirname ?? ".", "..", "vale-styles");
  if (!existsSync(stylesDir)) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version: ver,
        status: SCANNER_STATUS.UNAVAILABLE,
        durationMs: 0,
        findingsCount: 0,
        reason: "Vale styles directory missing.",
      },
      evidence: [],
    };
  }

  const segments = extractUserFacingCopy(tree, profile).filter((s) => !s.isNavChrome && !s.isLegal);
  if (segments.length === 0) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version: ver,
        status: SCANNER_STATUS.OK,
        durationMs: 0,
        findingsCount: 0,
      },
      evidence: [],
    };
  }

  const started = Date.now();
  const cfgDir = await mkdtemp(join(tmpdir(), "slopcheck-vale-"));
  try {
    const ini = [
      `StylesPath = ${stylesDir}`,
      "MinAlertLevel = suggestion",
      "[*]",
      "BasedOnStyles = Slopcheck",
    ].join("\n");
    const cfgPath = join(cfgDir, ".vale.ini");
    await writeFile(cfgPath, ini, "utf8");

    const corpusLines = segments.map((s) => s.text.replace(/\r?\n/g, " "));
    const corpusPath = join(cfgDir, "extracted-copy.txt");
    await writeFile(corpusPath, corpusLines.join("\n"), "utf8");

    const res = await runProcess(bin, ["--config", cfgPath, "--output=JSON", corpusPath], {
      cwd: cfgDir,
      timeoutMs: 30_000,
    });

    if (!res.stdout) {
      return {
        scannerRun: {
          tool: "vale-copywriting",
          version: ver,
          status: res.ok ? SCANNER_STATUS.OK : SCANNER_STATUS.FAILED,
          durationMs: Date.now() - started,
          findingsCount: 0,
          reason: res.ok ? undefined : res.reason || res.errorMessage,
        },
        evidence: [],
      };
    }

    const parsed = JSON.parse(res.stdout);
    const matches = parsed[corpusPath] || Object.values(parsed)[0] || [];
    const evidence = [];

    for (const hit of matches) {
      const seg = segments[(hit.Line || 1) - 1];
      if (!seg) continue;
      const rule = mapValeCheckToRule(hit.Check || "");
      evidence.push(
        makeCopyEvidence({
          toolName: "vale-copywriting",
          toolVersion: ver,
          ruleId: rule.ruleId,
          commitSha,
          seg,
          classification:
            hit.Severity === "error" ? CLASSIFICATIONS.CONFIRMED_DEFECT : rule.classification,
          severity: hit.Severity === "error" ? "high" : rule.severity,
          title: rule.title,
          why: rule.why,
          suggestion: `${rule.suggestion} (${hit.Message || ""})`,
          mustPreserve: rule.mustPreserve,
          certainty: rule.certainty,
        })
      );
    }

    return {
      scannerRun: {
        tool: "vale-copywriting",
        version: ver,
        status: SCANNER_STATUS.OK,
        durationMs: Date.now() - started,
        findingsCount: evidence.length,
      },
      evidence,
    };
  } catch (err) {
    return {
      scannerRun: {
        tool: "vale-copywriting",
        version: ver,
        status: SCANNER_STATUS.FAILED,
        durationMs: Date.now() - started,
        findingsCount: 0,
        reason: err?.message || "Vale execution error",
      },
      evidence: [],
    };
  } finally {
    await rm(cfgDir, { recursive: true, force: true });
  }
}
