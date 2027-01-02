# AX-216 previews (2026-12-26) — regression fixtures

Source: `Axion-AU/axion-sites` commit `62d4ef8` ("Add five bespoke local-business
website previews (AX-216)"), `public/previews/<slug>/index.html`.

The five files are byte-for-byte copies of that commit, verified with `sha256sum`:

| File | SHA-256 |
| --- | --- |
| `215-queens-restaurant-bar/index.html` | `6e45885e9483b62d413afe94c7faa892432b1230e93f9102f2bce1f8066ec1f9` |
| `billys-central/index.html` | `1188b07623cea35eb6dc68cf02e68eda482e8fa843e698ca3ebab7cb8bd836ca` |
| `cbdway-mover/index.html` | `f9d3de08c1c8879a799692ba864be008ddb1ef232a9826d90ec0cbf57e2b8e2d` |
| `lincoln-property-group/index.html` | `2ab8a4b5409cc325984ef6188eac0e18a36a09c15496117f774bcd84a686fa90` |
| `melba-mortgage-broker/index.html` | `529cf788b13a68ae4e36c34997a1fbfcf37964155ba6cf36da7b8e52e5d2d81d` |

Observed on 2026-12-26: every file passed `scripts/design-scan.mjs` with
`findings: []` and `impeccableStatus: "ok"`. The fixtures are kept unedited.

- Four pages have short labels immediately before `h3` headings with no tracked
  uppercase treatment and no semantic `eyebrow`/`kicker` class: `.num` on 215
  Queen's and Melba, `.time` on Billy's Central, `.n` on CBDWAY Mover.
- Lincoln Property Group has no pre-heading label; its small text is `<dt>`
  definition-list labels and `.spec` label/value pairs.
- All five size the hero `h1` with CSS `clamp(...)`, which Impeccable's static
  parser did not resolve, so its `oversized-h1` rule was skipped even though the
  resolved desktop font size is 74–88px.
