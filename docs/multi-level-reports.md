# Multi-Axis Full-Tree Report Engine

The A$79 automated deliverable analyses a public GitHub repository tarball (up to 1,500 text files, 8 MB total) across four deterministic static axes and converts findings into an ordered Wave 1 to 3 engineering backlog (`src/report/backlog.js`):

1. **Codebase and Architecture (`src/analysis.js`, `src/report/architecture.js`, `src/report/quality.js`, `src/report/inventory.js`):**
   - Full-tree execution of the 11 core checks.
   - Static JS/TS import graph: circular dependencies, high fan-in hotspots, thin wrappers, modules >= 400 lines, and scattered external SDK/HTTP calls outside adapter seams.
   - CI workflows, pre-commit hooks, untested critical domain modules, production vs test type escapes, and npm/pnpm/yarn lockfile licence inventory.
2. **Design and Chrome Consistency (`src/report/surfaces.js` - `design`):**
   - Static CSS/markup detection of hairline+blur card shadows, decorative kickers, pulsing dots, thick accent stripes, sub-12px functional text, hidden mobile nav, and divergent header/footer chrome across multi-page HTML.
3. **Copy Clarity (`src/report/surfaces.js` - `copy`):**
   - Em-dash density, manufactured contrast reveals, stock buzzwords, and generic CTA labels.
4. **SEO and AI Discovery Readiness (`src/report/surfaces.js` - `growth`):**
   - Unique title, meta description, canonical tag, JSON-LD, `robots.txt`, `sitemap.xml`, `llms.txt`, and `pricing.md`.

## Commercial Tiers Currently Offered

- **A$0 Free Browser Scan** (`/`): 40-file browser scan with clickable GitHub evidence, shareable URL, copyable summary, and printable layout.
- **A$79 Automated Report and Ticket Backlog** (`/report/`): Full-tree PDF report + Wave 1 to 3 Markdown backlog delivered via email and 7-day signed links.
- **A$490 Human Review** (`/report/#human-review`): Optional manual engineering inspection via read-only access returning a written one-page memo with one revision included.
