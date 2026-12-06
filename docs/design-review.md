# Design and UX review

Priya has one week to judge an inherited codebase and needs a result she can
forward to a non-technical client. Judged against `user-journey.md` and the v2
contract in `architecture.md`.

## 1. The five biggest problems

**1. The findings don't implement the v2 contract.** `push()` (`app.js:133`)
takes `(sev, points, title, detail, evidence)`; `checked`, `why`, `confidence` and
`limitation` don't exist. Those are Priya's answer to "how do you know?", and
without them this is a vibe with a score. Evidence is a non-clickable `<code>`
chip (`styles.css:124`), so the journey's success moment — opening two files in a
client call — never happens.

**2. The page leads with the number the docs say isn't the product.** The
scorecard (`index.html:57-73`) puts a 190px ring and a grade above the findings;
`app.js:292` calls it "Do not ship this yet", a verdict rather than an ordering
device. A `/100` ring reads as a probability.

**3. The paid offer is the v1 offer, and it is invisible.** `index.html:85` is
`id="review"`, the nav says "Human review" (`:26`), and the block sells A$490 of
human time through a `mailto:`. It sits inside `#result[hidden]`, so a newcomer
sees no offer and the nav link is a dead anchor until a scan runs.

**4. The page markets checks the architecture removed, and the code still runs
them.** `index.html:118-121` promises CI workflows, TODO density and placeholder
copy; `architecture.md:84-89` removed all three, yet `app.js:221-270` still ships
them, undisclosed. One such finding ends the "every claim tied to a file"
promise.

**5. Nothing supports forwarding on paper.** The share link (`index.html:77-83`)
encodes only `?repo=` and makes the recipient re-run the scan. No print
stylesheet, and a `#080b10` body prints black — yet her artefact is a PDF. The
summary (`app.js:288-292`) has no counts and no repo name.

## 2. Proposed structure

1. **Header** — brand, "How it works", "What it can't do", a quiet "A$79 report"
   link.
2. **Hero** — what she inherited, what is read, the form, a trust line, one link
   to a finished example.
3. **What you get** — one real finding card above the fold with all five contract
   fields. Cut the four-card grid (`index.html:117-122`).
4. **Result** — counts and the top two issues, score demoted, findings, limits
   directly beneath them, then copy link, copy summary, print.
5. **The report offer** — never gated: contents, delivery time, price, button,
   sample page, and human review as a one-line add-on.

## 3. Hierarchy and visuals

- **Accent means action only.** Today it marks the brand, eyebrow, gauge, button
  and every link (`styles.css:44, 51, 71, 95`), so nothing stands out. Reserve it
  for the primary button and focus rings.
- **Demote the gauge** to 96px, or swap it for a number and a 6px bar; the
  findings' `<h3>` should dominate the result.
- **Render the contract as a `<dl>`** — Checked / Why it matters / Confidence /
  Limit — with evidence as `<a>` links to `github.com/{repo}/blob/…`.
- **Add `@media print`**: white ground, black text, no nav or offer, evidence URLs
  expanded. Add `:focus-visible` rings everywhere.

## 4. Mobile and accessibility

- `nav { display: none }` at 760px (`styles.css:177`) drops three links, and the
  `<br>` at `index.html:34` plus `6vw` type makes four lines at 360px.
- `.linkbtn` in running text is about 17px tall, under the 24px target.
- Long repo names overflow `#repo-name` and `#share-link`; add
  `overflow-wrap: anywhere` and a "scan another" control.
- `aria-live="polite"` on all of `#result` (`index.html:57`), a second live region
  on `#status`, and a 28ms count-up (`app.js:318-322`) make an announcement storm.
  Drop the live region; focus `#summary` after render.
- The count-up ignores `prefers-reduced-motion`, which only disables CSS, and
  severity rides only on `.bar` colour; add the word "High".
- `#repo { outline: none }` (`styles.css:67`) leaves only a border tint; errors
  use `role="status"` where `role="alert"` is needed.
- Placeholder text is 3.1:1 against the field; raise it.

## 5. Copy changes

**Hero.** Eyebrow: *"Free scan of a public repo · no signup"*. H1: *"You have
inherited someone else's codebase. Find out what it will cost to own."* Lede:
*"Paste a public GitHub repo and Ship Readiness reads it for what makes code expensive
to own: no tests, type checks switched off, credentials in the tree. Every finding
names the file, says what was checked, and states what it cannot prove — so you
can forward it without translating it."*

**Input.** Label: *"Public GitHub repository"*. Placeholder: *"owner/repository"*.
Button: *"Run the free scan"*. Helper: *"A repo name or a github.com URL. We read
up to 40 source files; nothing is uploaded."*

**Result summary.** Heading: *"7 problems in 34 sampled files."* Sub-line: *"The
two that matter most: no test files anywhere, and TypeScript strict mode is off.
Both are fixable in a week; neither gets cheaper by waiting."* Score label: *"Risk
score 42 / 100: a weighted count, not a probability. The findings below are the
product."*

**Paid CTA.** Eyebrow: *"The full report"*. Heading: *"The same findings, written
for the client."* Body: *"The free scan names the problems. The A$79 report turns
them into a document you can send: every finding with the file that proves it, why
it matters in plain English, what could not be checked, a remediation order, and
an effort estimate, emailed within ten minutes of payment."* Price: *"A$79"* /
*"inc. GST · one report, one repo"*. Button: *"Buy the report — A$79"*. Fine
print: *"Paid by card. If the repo turns out to be private, refunded in full."*
Add-on: *"Want a person to read it too? A human review is A$490 on top: same
page, three working days."*
