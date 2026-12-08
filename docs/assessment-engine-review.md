# Independent SlopCheck assessment review

## Commercial decision

Keep [M1 open](https://github.com/Axion-AU/slopcheck/issues/2). The updated engine gives specific, evidence-backed simplification candidates and removes several unjustified remediation instructions. It still misses behavior that a reviewer can establish from source, including F1's history dispatch and its database update ordering. These three repositories are useful regression cases. They provide too little evidence to accept the A$79 assessment or start [Remediate](https://github.com/Axion-AU/slopcheck/issues/3).

The review used the captured pre-change runner, the saved reports, the project documentation and the GitHub roadmap. Source was reviewed at the three commit IDs below. I evaluated whether each proposal removes behavior or policy, and whether an existing caller, test, framework contract, or deployment would break. I did not execute benchmark repository scripts or run attacks.

## Repository acquisition

The 112-file self-assessment was reproducible by running the baseline image on its own `/app` directory on Nexus Debian. That image contains the root manifest plus `src/`, `runner/`, `scripts/` and `test/`. It omits `public/`, `docs/`, `.github/` and the root lockfile. The captured pre-change working tree had **161 files** under the same scanner acquisition exclusions. Its workflow was visible and the 112-file report's “CI missing automated tests” claim disappeared. The file counts and identical CI false positive reproduce the historical failure mode. The historical command and archive digest were not saved.

The claimed 159-file run could not be verified from its original input. The older saved `slopcheck-v3-metrics.json` says 147. The published `Axion-AU/slopcheck` commit had **66 tracked files**. That checkout predates the uncommitted Docker runner and must be treated as a distinct benchmark.

| Input | Revision | Archive SHA-256 |
| --- | --- | --- |
| Engage | `66294066a4655eda9feb596034d99638bf8119f6` | `abcb22efcea4e9cd983e83f2534317d53bc30574c054ba55b4b2cc139b6a16ca` |
| F1 Results Tracker | `3bb3d34a230a9f28293da7a097367dbdc79057fc` | `e9e29ed495aa23ea3bff936cc5c903938f558a341f3a50e1255c996fbfa316bc` |
| SlopCheck published main | `e946253f5f1c0d908212bb5f9d112869729bbed9` | `a27a083d4f651321627fbdadfc3d8aa27b719ea656792a8beb7ab854ee34735d` |
| SlopCheck pre-change workspace | Local archive | `2ace58ec6c78a9e146d185ad5e1ef0dd3bc9710ead7b577992185712749de6ca` |

The Docker CLI now refuses its own image directory as input. Git archive input records its embedded SHA, optionally requires an expected SHA, and can run independently of GitHub. The paid Docker path resolves GitHub's default branch to a commit before downloading, checks an embedded commit when present, and includes the archive digest and omissions in the report. A retry may resolve a newer default branch. Persisting the first acquired revision across retries remains an M1 delivery requirement. The legacy inline path remains separate and was not used to claim Docker parity.

## Independent engineering judgement

### Engage

- **Consolidate search policy if the two entry points should change together.** `escapeRegex` is identical and both search filters cover the same seven fields. Remove one copy of the escaping implementation. Share the field list or filter only if the public and internal search contracts should evolve together. Preserve visibility predicates and their separate tests. The prior report flagged the constructed expressions as risks without crediting escaping; it missed the common policy. [Internal search](https://github.com/Fusion-Party-Aus/Engage/blob/66294066a4655eda9feb596034d99638bf8119f6/src/lib/proposal-register.ts#L315) · [Public search](https://github.com/Fusion-Party-Aus/Engage/blob/66294066a4655eda9feb596034d99638bf8119f6/src/lib/public-proposals.ts#L195)
- **Keep the browser's section comparison.** The timing-rule matches compare a URL fragment against public section keys. The comparison implements tab selection. A constant-time rewrite adds complexity with no security benefit here. The collaboration regex also restricts its interpolation to bounded alphanumeric input. The current scanner still asks for context review on these matches. [Settings UI](https://github.com/Fusion-Party-Aus/Engage/blob/66294066a4655eda9feb596034d99638bf8119f6/src/components/PlatformSettings.tsx#L632) · [Inbox filter](https://github.com/Fusion-Party-Aus/Engage/blob/66294066a4655eda9feb596034d99638bf8119f6/src/lib/collaboration.ts#L1202)
- **Check service identity and preserve initialisation.** The top historical remediation told an agent to set a non-root image user. The startup script creates and changes ownership of a replica key before delegating to the base entrypoint. Check the running process identity and test clean and existing volumes before recommending that change. The image policy match alone does not establish the lifecycle defect. [Staging image](https://github.com/Fusion-Party-Aus/Engage/blob/66294066a4655eda9feb596034d99638bf8119f6/docker/mongo.Dockerfile#L1) · [Startup script](https://github.com/Fusion-Party-Aus/Engage/blob/66294066a4655eda9feb596034d99638bf8119f6/docker/mongo-start.sh#L1)
- **Keep framework entry points and the shared visibility predicate.** Thin Astro routes serve as registered interfaces. The coarse database filter and precise in-process visibility check serve different purposes, and deleting the latter changes the access contract. Strict TypeScript was already inherited. An `any` count and a CCN target do not identify a specific change that removes these costs. [Visibility contract](https://github.com/Fusion-Party-Aus/Engage/blob/66294066a4655eda9feb596034d99638bf8119f6/src/lib/public-proposals.ts#L199) · [TypeScript configuration](https://github.com/Fusion-Party-Aus/Engage/blob/66294066a4655eda9feb596034d99638bf8119f6/tsconfig.json)

### F1 Results Tracker

- **Fix history dispatch and update ordering before a general test initiative.** The main menu calls `self.options[choice][1]().run()` for both submenu classes and functions. `view_history` already starts a menu loop, so returning from it leaves the dispatcher expecting an object it did not receive. Going back starts another main menu instead of returning to its caller, which grows the call stack on repeated navigation. Separately, the CLI commits update metadata before the archive is downloaded and extracted, so an interrupted update can make the next start skip the file it still needs. Verify history navigation and one failed-then-retried update. The package initializer already provides the `db_store_history` alias. It is a real compatibility binding. [Dispatch and navigation](https://github.com/finneh4249/f1-results-tracker/blob/3bb3d34a230a9f28293da7a097367dbdc79057fc/src/menus/main_menu.py#L35) · [Package alias](https://github.com/finneh4249/f1-results-tracker/blob/3bb3d34a230a9f28293da7a097367dbdc79057fc/src/structures/__init__.py) · [Update order](https://github.com/finneh4249/f1-results-tracker/blob/3bb3d34a230a9f28293da7a097367dbdc79057fc/src/structures/app_structures.py#L52)
- **Remove the extra standings query after confirming race input validation.** The race-results screen calls the standings function, passes the built-in `type`, and overwrites the returned value with race results. The first query appears to serve as accidental validation through exception handling. Keep explicit validation and check a valid round and an unavailable round through the menu. [Race results](https://github.com/finneh4249/f1-results-tracker/blob/3bb3d34a230a9f28293da7a097367dbdc79057fc/src/menus/standings/race_results.py#L45)
- **Keep the base menu and remove pass-through overrides as convenient.** The base owns input behavior. Most subclasses repeat one identical override. Removing those overrides preserves normal inherited calls. Separate input formatting or validation would justify an override. [Base menu](https://github.com/finneh4249/f1-results-tracker/blob/3bb3d34a230a9f28293da7a097367dbdc79057fc/src/structures/app_structures.py#L19) · [Example override](https://github.com/finneh4249/f1-results-tracker/blob/3bb3d34a230a9f28293da7a097367dbdc79057fc/src/menus/advanced_menu.py#L23)
- **Treat scanner matches in proportion to the CLI.** The clear-screen command uses two fixed literals and the year and round are converted to integers in reviewed menu paths. Keep verifying the identifier allowlists and SQLite binding where useful. The old report treated these matches as confirmed security failures and allocated 12–32 hours to authentication and HTTP tests the application does not need. [Clear-screen helper](https://github.com/finneh4249/f1-results-tracker/blob/3bb3d34a230a9f28293da7a097367dbdc79057fc/src/structures/app_structures.py#L7) · [Query callers](https://github.com/finneh4249/f1-results-tracker/blob/3bb3d34a230a9f28293da7a097367dbdc79057fc/src/menus/standings/race_results.py#L29)

### SlopCheck

- **Resolve provenance first.** A path that claims full scope must start with a separately supplied snapshot. The old report prioritised a CI gap caused by the image layout, then required complexity below CCN 18. The workflow exists in the complete working tree. The useful CI question is whether to enforce the already-present lockfile with `npm ci`, and whether the actual deployment workflow runs the expected tests.
- **Remove the unsupported host-runner seam.** The prior Docker fallback invoked `--oneshot-dir` with no handler. The same path silently fell back to running scanners on the host if the Docker process failed. The paid path now uses its sole tested adapter, the isolated container.
- **Keep the generated browser copy.** The workspace build copies `src/analysis.js` byte-for-byte to `public/analysis.js` for static delivery. This is one edited source. The published revision also contains independent `severityRank` copies in the browser, plan and inventory. The detector can show those copies. Sharing the two paid report functions may help if their ordering policy must change together. Pulling an extra runtime import into the browser copy would require a delivery change for little benefit. [Build copy](https://github.com/Axion-AU/slopcheck/blob/e946253f5f1c0d908212bb5f9d112869729bbed9/scripts/build.mjs#L4) · [Plan](https://github.com/Axion-AU/slopcheck/blob/e946253f5f1c0d908212bb5f9d112869729bbed9/src/report/plan.js#L92) · [Inventory](https://github.com/Axion-AU/slopcheck/blob/e946253f5f1c0d908212bb5f9d112869729bbed9/src/report/inventory.js#L339)
- **Keep the assessment-to-report contract.** One assessment result supplies the same candidates to the executive view, technical appendix, Markdown and evidence JSON. Keep framework/rendering boundaries that pay for themselves. The browser scan and legacy inline fulfilment path still have different coverage and policy, so consumer migration calls for separate verification.

## Implementation decisions

- Integrate deletion evidence in the existing assessment flow. The TypeScript compiler resolves local binding and call identity. Python's standard parser finds one-statement inherited forwarding and a narrow overwritten-call pattern. Matching named JS/TS return expressions use bound parameter positions, retain operator and literal tokens, and still require common business ownership before consolidation.
- Keep candidates outside mandatory work. Each specifies what to remove, the source locations and the verification needed. Cyclomatic complexity remains a measurement. Ordinary type escapes and generic spread-of-concern signals no longer create refactor tickets. Ruff matches and default image user findings require context, and missing test signals prompt a small verification task scoped to the application's interface.
- Use zero mandatory inference. Compiler and framework-aware tools, dependency graph limits, clone detection and optional inference experiments are covered in the [research and pilot](slop-detection-research.md). The tested small model made risky public-interface deletion decisions and remains outside the decision path.
- Defer broad unused export and dependency checks unless all entry points and tooling are understood. Dynamic imports, plugins, reflection, CLI entry scripts and compatibility promises can make apparent dead code valuable. Proving a dead branch, a second source of truth or an obsolete compatibility layer generally requires contract or runtime evidence. Keep a candidate provisional when that evidence is unavailable.

## Verification

Nexus Debian ran the original Dockerfile with the pinned scanner toolchain. The final pass mounted the updated runner, source, scripts and test directories into that image read-only. Each input archive was mounted separately. Container limits were two CPUs, 2 GiB RAM, 256 processes and 512 MiB of scratch space, with a non-root user, all capabilities dropped and a read-only root filesystem. Advisory lookup used outbound network access. No target build, scripts or dependencies were executed.

| Input | Baseline to updated read scope | Baseline to updated remediation / investigation tickets | Updated specific simplifications | Wall time / peak Node RSS |
| --- | --- | --- | --- | --- |
| Engage | 617/672 to 617/672 | 2 / 5 to 1 / 4 | One duplicate `escapeRegex` implementation | 25.0 s / 264 MiB |
| F1 Results Tracker | 21/52 to 24/52 | 2 / 1 to 0 / 2 | Eight redundant overrides and the discarded standings query | 1.9 s / 112 MiB |
| SlopCheck published main | 66/66 to 66/66 | 1 / 3 to 0 / 3 | One group of independent `severityRank` implementations | 3.2 s / 148 MiB |
| SlopCheck captured workspace | 161/161 to 161/161 | 0 / 2 to 0 / 2 | One independent duplicate group. Generated browser copy explicitly kept | 6.9 s / 168 MiB |

- The saved Engage Docker report had eight tickets and the controlled replay had seven. It used an unrecorded default branch, and neither the advisory inputs nor the historical tool run were frozen. The table uses the replay for fair input comparison. Engage now discloses 54 binary files and one oversized file. F1 reads three empty package files that were previously omitted and accounts for 28 binary files. F1’s main workflows are small enough for a focused CLI test. One dependency is unpinned, so the advisory output cannot cover every installed version.
- `npm test` passed 122 tests. The Docker engine tests, real-tool regression corpus, and mocked paid-job lifecycle passed. The lifecycle verified commit-pinned requests, artifact delivery, retry and refund handling, and zero leaked job directories. The CLI rejected the image directory. These checks do not establish live fulfilment readiness.
- The PDFs, Markdown and JSON were checked for matching revision, archive digest, verdict, backlog IDs, total effort and simplification identifiers. Every structured simplification resolves to the same raw evidence item. Public source links use the pinned SHA. All backlog locations resolve to structured evidence. A live GitHub acquisition of F1 matched the pinned archive run on read scope and ordered evidence IDs. The archive digest identifies the packaged input, so GitHub’s tarball and the local Git archive have different digests for the same commit. Availability and data coverage still vary by tool.
- The edited engine retains zero mandatory inference and made no paid model calls. Wall time and Node RSS above are measured. They exclude scanner child-process peak memory, infrastructure and fulfilment overhead. The benchmark does not establish actual marginal cost.
- The snapshot digests, baseline reports and updated evidence are recorded here and in the local verification directory `.tmp/engineering-review/`. No repository was modified outside this workspace, and no deployment, checkout or pricing changes were made.

The roadmap records the [M1 findings and validation](https://github.com/Axion-AU/slopcheck/issues/2#issuecomment-7435767862) and the [optional inference pilot](https://github.com/Axion-AU/slopcheck/issues/7#issuecomment-7435709920).

### Reproduce

Create the input from a pinned clone and invoke the runner using the Dockerfile from the workspace. Mount the input separately from the checkout used for the build.

```sh
git -C /path/to/engage archive --format=tar.gz --prefix=snapshot/ \
  -o /absolute/inputs/engage.tar.gz 66294066a4655eda9feb596034d99638bf8119f6

docker build -f runner/Dockerfile -t slopcheck-review .
docker run --rm --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --pids-limit=256 --memory=2g --cpus=2 --user 65532:65532 \
  --tmpfs /tmp:rw,noexec,nosuid,size=512m \
  -v /absolute/inputs:/inputs:ro -v /absolute/reports:/reports \
  slopcheck-review node scripts/run-assessment.mjs /inputs/engage.tar.gz \
  --archive --repo Fusion-Party-Aus/Engage \
  --expect-commit 66294066a4655eda9feb596034d99638bf8119f6 \
  --out /reports/engage
```

Use an output directory writable by UID 65532. Use the same input archive for engine comparisons. Use `--offline` to omit network advisory checks when comparing local deterministic rules. Git creates the archive commit record in a global PAX header. [Git archive documentation](https://git-scm.com/docs/git-archive)
