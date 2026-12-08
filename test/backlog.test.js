import { test } from "node:test";
import assert from "node:assert/strict";

import { analyse } from "../src/analysis.js";
import { extractTarGz } from "../src/repo/tar.js";
import { buildReport } from "../src/report/report.js";
import { fixtureTarball } from "./helpers.js";

test("buildBacklog generates Wave 1-3 tickets with blocking edges, evidence, acceptance criteria and Markdown", async () => {
  const tree = await extractTarGz(fixtureTarball());
  const analysis = analyse({ meta: { truncated: tree.truncated, fullTree: true }, paths: tree.paths, files: tree.files });
  const report = buildReport({
    repo: { owner: "example", repo: "messy-repo" },
    analysis,
    tree,
    orderId: "cs_backlog_test",
    generatedAt: new Date("2026-12-05T01:00:00.000Z"),
  });

  const { backlog, backlogMarkdown, decisionPosture } = report;
  assert.ok(decisionPosture && decisionPosture.label);
  assert.ok(backlog.tickets.length >= 6);
  assert.ok(backlog.frontier.length >= 1);

  for (const ticket of backlog.tickets) {
    assert.match(ticket.id, /^SLOP-\d{2}$/);
    assert.ok([1, 2, 3].includes(ticket.wave));
    assert.ok(ticket.whatToChange.length > 20);
    assert.ok(ticket.acceptanceCriteria.length >= 2);
    assert.ok(ticket.agentPrompt.length > 20);
    assert.ok(ticket.effort.min > 0 && ticket.effort.max >= ticket.effort.min);
    for (const blocker of ticket.blockedBy) {
      assert.ok(backlog.tickets.some((t) => t.id === blocker), `blocker ${blocker} exists`);
    }
  }

  // Wave 1 must have immediate risk items (secret-pattern, committed-env, unsafe-html, copyleft-prod)
  assert.ok(backlog.waves[0].tickets.length >= 3);
  // Wave 2 must include baseline tests and strict mode
  assert.ok(backlog.waves[1].tickets.some((t) => /test/i.test(t.title)));
  assert.ok(backlog.waves[1].tickets.some((t) => /strict/i.test(t.title)));

  // Markdown backlog has no em-dashes or en-dashes and carries every ticket ID
  assert.doesNotMatch(backlogMarkdown, /[\u2013\u2014]/);
  for (const ticket of backlog.tickets) {
    assert.ok(backlogMarkdown.includes(`### ${ticket.id}:`), `markdown includes ${ticket.id}`);
  }
});
