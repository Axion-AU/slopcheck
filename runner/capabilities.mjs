/* Runner startup capability verification & profile readiness matrix.
 *
 * Probes every scanner defined in SCANNER_CATALOGUE and computes which
 * assessment profiles (`standard-79`, `deep-security`) this runner can
 * honestly advertise and execute. Exits non-zero when required capabilities
 * are absent so a degraded runner never accepts paid jobs it cannot fulfil.
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { SCANNER_CATALOGUE, listCatalogueEntries } from "../src/engine/catalogue.js";
import { ASSESSMENT_PROFILES } from "../src/engine/profiles.js";
import { probeVersion, resolveBin } from "../src/engine/scanners/exec.js";

function countYamlRules(dir, depth = 0) {
  if (!dir || !existsSync(dir) || depth > 4) return 0;
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) count += countYamlRules(join(dir, entry.name), depth + 1);
    else if (/\.ya?ml$/i.test(entry.name)) count++;
  }
  return count;
}

export async function checkCapabilities({
  rulesDir = process.env.OPENGREP_RULES_DIR || "/opt/slopcheck-rules",
  requireProfiles = ["standard-79"],
} = {}) {
  const entries = listCatalogueEntries().filter((e) => e.id !== "browser-heuristics");
  const tools = {};

  for (const entry of entries) {
    if (!entry.binary) {
      tools[entry.id] = { id: entry.id, ok: false, version: null, reason: "no binary defined" };
      continue;
    }

    const bin = resolveBin(entry.binary);
    let version = await probeVersion(bin, entry.versionArgs || ["--version"]);
    if (!version && entry.fallbackBinary) {
      version = await probeVersion(entry.fallbackBinary, [entry.id, "--version"]);
    }

    if (entry.requiresRulesDir) {
      const ruleFiles = countYamlRules(rulesDir);
      const ok = Boolean(version && ruleFiles > 0);
      tools[entry.id] = {
        id: entry.id,
        ok,
        version: version || null,
        rulesDir,
        ruleFiles,
        reason: !version ? `${entry.binary} missing` : ruleFiles === 0 ? `no YAML rules found in ${rulesDir}` : "ready",
      };
      continue;
    }

    tools[entry.id] = {
      id: entry.id,
      ok: Boolean(version),
      version: version || null,
      reason: version ? "ready" : `${entry.binary} not installed`,
    };
  }

  const profileStatus = {};
  const supportedProfiles = [];

  for (const profId of ["standard-79", "deep-security"]) {
    const prof = ASSESSMENT_PROFILES[profId];
    const missingRequired = [];
    const missingOptional = [];

    for (const toolId of prof.scanners) {
      const cat = SCANNER_CATALOGUE[toolId];
      const probe = tools[toolId];
      if (!cat || !probe) continue;
      if (!probe.ok) {
        if (cat.requiredForProfiles.includes(profId)) missingRequired.push(toolId);
        else missingOptional.push(toolId);
      }
    }

    const ready = missingRequired.length === 0;
    if (ready) supportedProfiles.push(profId);
    profileStatus[profId] = { ready, missingRequired, missingOptional };
  }

  const missingForRequired = requireProfiles.filter(
    (p) => !profileStatus[p] || !profileStatus[p].ready
  );

  return {
    ok: missingForRequired.length === 0,
    requireProfiles,
    supportedProfiles,
    missingForRequired,
    profileStatus,
    tools,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const reqIdx = process.argv.indexOf("--require");
  const requireProfiles =
    reqIdx !== -1 && process.argv[reqIdx + 1]
      ? process.argv[reqIdx + 1].split(",").map((s) => s.trim()).filter(Boolean)
      : ["standard-79"];

  const report = await checkCapabilities({ requireProfiles });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) {
    console.error(`Capability check failed for required profiles: ${report.missingForRequired.join(", ")}`);
    process.exit(1);
  }
}
