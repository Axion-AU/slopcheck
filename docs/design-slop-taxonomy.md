# Design-Slop Taxonomy v1 (2026-12-14)

Origin: Ethan Cornwill's manual review of Axion's three benchmark websites
(2026-12-14 01:15 AEDT), which passed every pipeline gate yet read as
AI-generated. Each observation below is a permanent labelled fixture in
`test/corpus/design-slop/` (manifest.json), not a one-off fix.

## Why the old gates missed everything

Measured 2026-12-14 by running the tools the pipeline claimed to invoke:

| Capability | Reality |
|---|---|
| Impeccable `detect` | Flags hero-eyebrow-chip, kicker-above-heading, italic-serif-display on all three benchmarks (14/6/7 findings). **Never executed by the pipeline.** |
| SlopCheck ui-design scanner | `ui-eyebrow-kicker` matched literal class names only (renaming evades it); accent stripes counted only left/right inside a density score; no headline/emphasis/fake-affordance/redundancy rules. |
| SlopCheck impeccable adapter | Reported `unavailable` when `IMPECCABLE_BIN` pointed at the launcher script (self-exec recursion → probe timeout). Eyebrow rules also fell through to `optional_improvement`. |
| Humanizer / copywriting skills | "Loaded" was attested in a markdown record; no check output was ever produced or gated on. |
| Independent reviewers | Rubrics praised "coherent systems" and never scored pre-heading labels, edge stripes or headline construction. |

Registration in a registry is not invocation. Invocation without enforcement is not a gate.

## Classes

Every finding carries a class, because they are not the same kind of claim:

- **Objective defect** — broken/inaccessible/misleading regardless of taste (dead CTA, dotted leaders promising absent prices, missing alt). High confidence allowed.
- **Contextual quality deficiency** — wrong for this audience/genre (keyword-stuffed headline on a local bakery site; formal uncontracted copy where the owner writes casually).
- **Recognisable AI convention** — historically legitimate patterns whose current frequency makes them read as generated (eyebrow kickers, edge accent stripes, italic-serif display heroes, floating caption cards). Presence does **not** prove AI authorship; frequency, repetition and co-occurrence drive the perception. Flag with context + confidence, never as fraud.
- **Subjective preference** — recorded, not gated (specific typefaces unless part of a convention cluster).

## Patterns (ruleId → detection → exceptions)

| Rule | Pattern | Detection (pattern-level, substitution-aware) | Legitimate exceptions |
|---|---|---|---|
| `ui-eyebrow-kicker` | Tracked-uppercase pre-heading label | Literal classes **or** computed signature: text-transform uppercase + letter-spacing ≥0.08em (CSS class, renamed class, or inline style), short text, before a heading; **or** structural signature: short inline label (`span`, `small`, `em`, `mark`; ≤40 chars, ≤4 words) directly before an `h1`-`h3` (one wrapper element allowed), regardless of case or class name | Breadcrumbs, navigational indices, docs section furniture, labels inside anchors/buttons/headings |
| `ui-accent-border` | Decorative stripe on one edge | `border-<edge>` ≥2px solid (any edge), Tailwind `border-l-4` etc., `::before/::after` absolute thin bars, inset box-shadow stripes, SVG rect stripes | Selected-tab/focus indicators, progress, table rules, editorial blockquote rules |
| `ui-redundant-label` | Label restates heading | Eyebrow-class element whose words ≥60% overlap the following heading | None typical |
| `ui-hero-headline-construction` | Overlong/keyword-list hero headline; name+location repetition | >14 words or >110 chars; ≥3 comma segments that read as a service list; business name repeated >2× around hero | Long editorial headlines in journalism (contextual) |
| `ui-heading-emphasis-fragment` | Italic/accent-coloured fragment inside h1/h2 | `<em>/<span>` fragments in ≥2 headings or the h1 | Genuine linguistic emphasis, quoted phrases |
| `ui-fake-affordance` | UI promises information/function it doesn't deliver | Dotted leaders with no value in the same list; `href="#"` primary buttons | Leaders with prices shown; placeholder links in labelled prototypes |
| `ui-floating-caption` | Caption card floats over hero image | Absolutely-positioned caption-class element over imagery | Photography credits in editorial layout |

Impeccable upstream rules mapped in: `hero-eyebrow-chip`, `kicker-above-heading`,
`italic-serif-display`, `side-stripe-card`, `oversized-h1` → `recommended_simplification` on
brand/marketing surfaces (observations on dashboards). CSS `clamp()` values in
`font-size` declarations are resolved at the 1280x800 desktop viewport before
`impeccable detect` runs, so the upstream `oversized-h1` rule can evaluate
long display headlines that static HTML sizes with `clamp()`.

## AX-216 regression fixtures (2026-12-26)

`test/corpus/design-slop/ax216-2026-12-26/` preserves the five preview pages from
`Axion-AU/axion-sites` commit `62d4ef8` verbatim. Before the fix all five passed
`scripts/design-scan.mjs` with zero findings: four used short, title-case or
numeric pre-heading labels with no tracked-uppercase signature (`.num`, `.time`,
`.n`), and all five sized their hero `h1` with CSS `clamp()`, which Impeccable's
static parser did not resolve. The fixtures are regression inputs for
`ui-eyebrow-kicker`, Impeccable source/browser `oversized-h1`, and the commercial
copy audit; Lincoln Property Group is a negative control for `ui-eyebrow-kicker`
because it has no pre-heading label, and fails on Impeccable's `oversized-h1` and
`shape-assembled-illustration`.

`scripts/design-scan.mjs` now runs the commercial design/copy scanner set
(`runUiDesignScanner`, `runCopywritingStructuralAudit`, `runImpeccableScanner`)
plus Impeccable browser checks at 1280x800 and 390x844, and emits one acceptance
verdict. Axion's acceptance policy (`src/engine/design-acceptance.js`) makes
eyebrows (`ui-eyebrow-kicker`, `hero-eyebrow-chip`, `kicker-above-heading`,
`numbered-section-labels`), tautological copy (`copy-redundant-heading`,
`copy-repeated-messaging`), all Impeccable slop findings (advisory included),
non-advisory Impeccable quality findings and every non-observation SlopCheck
finding hard failures. See `docs/impeccable-integration-audit.md` for the full
Impeccable catalogue coverage audit.

## Pattern substitution (adversarial requirement)

Agents told "no side borders" reproduce the stripe on top, via `::before`,
inset shadow, SVG, or Tailwind arbitrary values. Detectors key on the
underlying visual pattern across orientations/properties/implementations.
`test/corpus/design-slop/adversarial/` holds one fixture per substitution
vector; a rule change that passes the literal case but fails a cousin is a
regression, caught by `scripts/eval-design-corpus.mjs`.

## Corpus & metrics (2026-12-14 baseline)

17 labelled cases: 3 Ethan benchmark snapshots (positives), 6 adversarial
substitutions, 4 legitimate exceptions, 4 held-out (2 pos / 2 neg, reported
separately, never tuned against). Train metrics at v1: precision 1.00 /
recall 1.00 on all tracked rules (small corpus — treat as smoke-level, grow
it with every manual review; see `docs/continuous-learning.md`).

## Positive references (human-designed, outside the AI ecosystem)

`docs/positive-references-2026-12-14.md` — 12 live examples (Bourke Street
Bakery, Lune, Kate Hill Flowers, Rawsons Electrical, St. JOHN, Moro…).
Common traits: type + real photography carry the page, owner voice in the
first screen, named specifics (suburbs, cut-off times, real builds), no
eyebrow chips or accent-border cards. New Axion builds are reviewed against
these, not against other AI output.

## Known gaps (honest)

- Invented wordmark replacing a real logo visible in photography: semantic;
  no deterministic rule. Covered by critique checklist, not code.
- Formal/unnatural copy register ("See what is…" vs "See what's…"):
  candidate patterns only; humanizer pass + reviewer judgement required.
  A copy-registration detector is future work, measured before gating.
- Rendered-layout checks (eyebrow tracking measured in px, stripes visible
  only after JS) need the browser; source inspection is an approximation.
  Impeccable `detect` covers part of this rendered space.

## Positive quality: the second axis (2026-12-14)

Founder feedback (see `docs/blandness-feedback-2026-12-14.jpg`): *"A website
containing zero detectable anti-patterns isn't necessarily a good website.
The absence of slop is a baseline, not a creative achievement."* The three
iterations map as: generic AI output → expressive but sloppy → clean but
bland. Target is the fourth quadrant: **distinctive & polished**.

SlopCheck detectors answer "what is wrong?" They must never be optimised
for exclusively: a page can reach zero findings by deleting everything
characterful. Remediation therefore follows **replace, don't just delete**:
when a treatment is removed, reconsider the surrounding composition and
substitute a deliberate, business-specific treatment (e.g. the bakery's
taped photograph — a personality carrier worth retaining in refined form —
rather than a bare rectangle).

Positive quality is scored separately, by independent reviewers against
`docs/positive-references-2026-12-14.md`, on five dimensions (1–10 each):

- **Character** — does it look/sound like this business, or any business?
- **Craftsmanship** — typography, spacing, alignment and detail care.
- **Visual interest** — photography/illustration/composition worth looking at.
- **Brand authenticity** — real logo, real photos, real voice; nothing invented.
- **Commercial appeal** — would the owner be proud to send customers here?

Gate guidance (Axion pipeline): no dimension below 5, mean at least 6.5,
else the critique verdict is FIX (blandness), regardless of detector score.
Fixture `exceptions/bland-clean.html` documents the failure mode: zero
findings, zero character. Detector-clean is necessary, never sufficient.

Commercial SlopCheck reports should keep the axes separate: findings
(defects/conventions with confidence) are not a design-quality score, and
a clean scan must not be marketed as "well-designed".
