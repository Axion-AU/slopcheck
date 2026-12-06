# Repository governance

This repository follows the Axion repository governance standard in [`Axion-AU/operations/governance`](https://github.com/Axion-AU/operations/tree/main/governance) and the `AGENTS.md` template there.

- `feature/*` or `fix/*` → `develop` → `release/*` → `main`, always by pull request.
- `release/*` → `develop` for release fixes; `hotfix/*` → `main` with mandatory reintegration into `develop`.
- `integration/*` → `develop` is the documented reconciliation path.
- Required check: `Git Flow Promotion`, pinned from `Axion-AU/.github`.
- Production deployments are created by Cloudflare Workers Builds from `main` only. No local `wrangler deploy` or `cf deploy` to production.
- Unmerged local changes cannot reach production. Preview builds are used for acceptance.

The local branch reconciliation effort is separate; this file does not integrate or alter it.
