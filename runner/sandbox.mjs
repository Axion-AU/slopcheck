/* Paid jobs use the hardened container configured in docker-compose.yml. */

import { runEngineAssessment } from "../src/engine/scanners/runner-orchestrator.js";

export async function runIsolatedAssessment({ tree, workDir, commitSha, assessmentProfile }) {
  if (process.env.SLOPCHECK_IN_CONTAINER !== "1") {
    throw new Error("Paid assessments require the isolated Docker runner.");
  }
  return runEngineAssessment({ tree, workDir, commitSha, assessmentProfile });
}
