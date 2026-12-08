# SlopCheck Editorial and Teardown Standards

SlopCheck exists to help founders and teams evaluate and simplify software with grounded evidence. Every public article, teardown, or guide exists to establish engineering credibility and earn reader trust — never to populate a content directory or exaggerate raw scanner counts.

---

## Mandatory Standards for Teardowns

Any future teardown published on SlopCheck must satisfy all nine criteria before publication:

1. **Mature selection:** Select sufficiently mature applications with meaningful engineering decisions and real or intended production usage. Do not publish teardowns of unfinished prototypes or early sketches.
2. **Establish context first:** State the software's development stage, constraints, and intended purpose before assessing deficiencies.
3. **Analysis beyond scanner output:** Provide substantive architectural, behavioural, and operational analysis that adds original engineering insight beyond enumerating static scanner findings.
4. **Practical consequences:** Explain what a deficiency actually costs in maintenance, correctness, security, or user experience rather than listing flagged patterns.
5. **Distinguish justified trade-offs:** Explicitly separate intentional, reasonable engineering trade-offs from genuine problems that warrant action.
6. **Demonstrate and verify remediation:** Where practical, implement a meaningful fix and show verification of its effect rather than stopping at critique.
7. **Independent educational value:** Each article must stand alone as useful engineering reading without requiring the reader to purchase a report or service.
8. **Restrained editorial craft:** Avoid sensationalised headlines (`"scored 19 out of 100"`), manufactured narratives, formulaic AI-generated prose, unnecessary conversion prompts, and ambiguous score framing that conflates a risk index (`0` = lowest risk, `100` = highest risk) with a quality score.
9. **Commercial & reputational review for Axion products:** Require explicit founder and reputational review before publishing any assessment of Axion's own software. Publishing an unfinished internal prototype as an example of deficient AI-generated code damages Axion's credibility as an engineering business and fails the validity requirement.

---

## Quality-Gated Publishing & Content Pruning (6 December 2026)

- **Quality over cadence:** Quality-gated publication under these standards supersedes any calendar quota (such as the fortnightly teardown target in `docs/acquisition-plan.md`). Nothing is published in the teardown slot until a subject and analysis meet every criterion above.
- **Removed content:**
  - `/teardowns/zetto/` and `/teardowns/` (failed brand credibility, editorial quality, and assessment validity; framed an unfinished internal prototype and a `19/100` structural risk index as if it were a quality score).
  - Thin SEO doorway pages (`/check/`, `/ai-code-review/`, `/technical-due-diligence/`, `/vibe-coding-risks/`, `/nextjs-code-review/`, `/lovable-app-review/`, `/bolt-app-review/`) built solely to capture search queries with repetitive conversion prompts.
  - Orphan `/care/` page (`public/care/`) referencing out-of-scope recurring plans and stale navigation.
- **Risk-index clarity:** Where the free 40-file browser scan displays its `0–100` index, copy explicitly labels it **Risk index** with lower-is-better polarity (`0` = lowest structural risk, `100` = highest risk; not a quality score). Paid A$79 reports use four-area verdicts (`Fix now`, `Investigate`, `Simplify`, `Keep as is`) rather than a numeric score.
