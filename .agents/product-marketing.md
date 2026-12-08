# Product Marketing Context

**Document version:** v1
**Last updated:** 2026-12-05

## Product Overview
**One-liner:** Browser-only structural risk scan for fast-built GitHub repositories, paired with an automated A$79 full-tree report and engineering ticket backlog.
**What it does:** Slopcheck inspects public GitHub repositories for structural problems that make software expensive to own: missing tests, silenced TypeScript checks, committed credentials, tracked build output, missing lockfiles, and unsafe HTML sinks. The free browser tool samples up to 40 files with clickable evidence links, while the automated A$79 report analyses the complete repository tarball, maps module seams and CI gates, inventories dependencies and licences, and delivers a PDF report plus an agent-ready Markdown ticket backlog.
**Product category:** Codebase Risk Assessment & Pre-Takeover Technical Due Diligence
**Product type:** Free browser engineering tool (acquisition) + automated one-off digital report (transactional) + optional human review
**Business model:** A$0 free browser scan (no signup), A$79 AUD inc GST one-off automated PDF + Markdown backlog, A$490 AUD optional human architecture review.

## Target Audience
**Target companies:** 2 to 25 person digital agencies, software consultancies, seed-stage startups, and micro-acquirers taking over or scaling AI-assisted web apps.
**Decision-makers:** Agency principals, technical leads, CTOs, and non-technical founders who hired external builders or shipped fast with AI coding tools.
**Primary use case:** Rapidly assessing what a fast-built repository will cost to maintain, stabilise, or hand to an engineer before signing a support retainer, buying an asset, or launching to paying customers.
**Jobs to be done:**
- Tell me, in plain language I can forward to a client or co-founder, what is structurally wrong with this repository and how much work it takes to fix.
- Turn raw static findings across the whole repository into an ordered backlog an engineer or coding agent can execute without guessing dependencies.
- Verify structural hygiene on every pull request in GitHub Actions without noisy style linting.
**Use cases:**
- Unpaid 1-week agency discovery before quoting a maintenance retainer or rebuild.
- Post-handover check on Lovable, Bolt, Cursor, or contractor-built Next.js/TypeScript repositories.
- Pre-acquisition technical sanity check on a small SaaS codebase.

## Personas
| Persona | Cares about | Challenge | Value we promise |
|---|---|---|---|
| Priya (Agency Principal) | Accurate scoping, client-ready proof, protecting margin on fixed-price retainers | One week of unpaid discovery; clients question why a working demo needs weeks of cleanup | Clickable file evidence in under a minute free, plus a forwardable A$79 summary with effort ranges and ordered tickets |
| Technical Lead / Rescuing Engineer | Test seams, CI gates, TypeScript strictness, module coupling, dependency licences | Static checklists dump unordered alerts instead of telling the team what blocks what | Wave 1 to 3 ticket backlog with `Blocked by` edges, acceptance criteria, and coding-agent prompts |
| Non-technical Founder | Knowing whether the app can take paying customers safely | Cannot tell if contractor or AI-generated code is maintainable or held together by workarounds | Plain-English posture ("Stabilise before scaling", "Targeted remediation", or "Maintain and verify") with zero hype |

## Problems & Pain Points
**Core problem:** AI coding tools and fast contractors ship working demos quickly, hiding structural debt (missing tests, disabled `strict`, committed `.env` files, scattered external clients, copyleft dependencies) until maintenance stalls.
**Why alternatives fall short:**
- Traditional enterprise SAST/SCA platforms require account onboarding, token permissions, and noisy configuration designed for security teams rather than handover scoping.
- Manual code reviews cost hundreds or thousands of dollars and wait days on an engineer's calendar.
- Generic AI chat reviews hallucinate issues without deterministic file evidence, repeatable scoring, or clear limits.
**What it costs them:** Under-quoted agency retainers, days lost debugging regressions without tests, unexpected credential rotations, and legal rework from unvetted licences.
**Emotional tension:** Fear of inheriting a liability disguised as a working app, paired with friction trying to explain invisible engineering risk to a non-technical stakeholder.

## Competitive Landscape
**Direct:** Online repo scanners and SAST tools (SonarCloud, Snyk, CodeClimate) - fall short for handover buyers because they target ongoing DevSecOps pipelines, require login/OAuth setup, and do not produce forwardable client summaries or effort-scoped remediation backlogs.
**Secondary:** Ad-hoc LLM prompts ("review my repo") - fall short because they hit context limits, invent non-existent defects, omit exact scope boundaries, and change wording on every run.
**Indirect:** Hiring a freelance senior engineer for an initial audit (A$500 to A$2,500) - falls short on speed and price for quick triage before a buyer commits.

## Differentiation
**Key differentiators:**
- Zero-signup browser execution for the free scan: nothing is uploaded or stored, and every finding links directly to the offending file on GitHub.
- Deterministic full-tree analysis at A$79: maps static import cycles, high fan-in hotspots, adapter seam leaks, CI gate gaps, untested critical paths, and npm/pnpm/yarn lockfiles.
- Two concrete deliverables in minutes: a forwardable PDF summary plus a standalone Wave 1 to 3 Markdown ticket backlog with blocking dependencies and acceptance criteria.
- Radical honesty: every finding states what was checked, why it matters, confidence, and explicit limitations, never claiming code is "secure" or "safe".
**How we do it differently:** Same deterministic ES module powers the free browser scan, the free GitHub Action, and the paid Worker fulfilment pipeline, keeping free genuinely useful without artificial crippling.
**Why customers choose us:** Faster than booking a consultant, more credible and concrete than pasting snippets into a chat window, and priced low enough (A$79 one-off) to expense without procurement approval.

## Objections
| Objection | Response |
|---|---|
| "Is this a security audit?" | No. Slopcheck is deterministic static analysis of source and configuration text. It checks structural maintainability and exposed key patterns, not runtime auth or business logic. |
| "Why pay A$79 if the browser scan is free?" | The free scan stops at 40 files and lists raw findings. A$79 reads the full tree (up to 1,500 files), audits CI gates, import cycles, module seams, and npm/pnpm/yarn licences, and delivers a forwardable PDF plus a Wave 1 to 3 Markdown ticket backlog. |
| "What if my repository cannot be read or the report fails?" | Orders that fail to fetch or build are refunded in full automatically, and any report not delivered as described qualifies for a 14-day refund. |
| "Can you scan private repositories?" | Not in the automated A$79 flow; export a temporary public copy or request the one-off A$490 human review with read-only access. |

**Anti-persona:** Enterprise AppSec teams seeking compliance certifications (SOC 2, ISO 27001), runtime DAST/penetration testing, or multi-language monorepo binary analysis.

## Switching Dynamics
**Push:** Inherited a messy Cursor/Lovable/Bolt build; manual discovery takes hours; client wants justification in writing before approving cleanup budget.
**Pull:** Instant browser evidence with clickable GitHub files; A$79 automated PDF + ready-to-paste coding-agent backlog delivered in minutes.
**Habit:** Opening the repo in VS Code and skimming files by hand for two hours, or pasting random files into ChatGPT.
**Anxiety:** Paying A$79 for a thin wrapper over the free scan, or getting overhyped claims they cannot defend to a client. (Countered by `/sample-report/`, inline `SLOP-05` ticket preview, and the 14-day refund guarantee.)

## Customer Language
**How they describe the problem:**
- "A client brought us an app built fast with Cursor and wants us to take it over."
- "I need to know if this repo is maintainable before I quote a fixed retainer."
- "Is there a quick sanity check before we buy or launch this?"
**How they describe us:**
- "A fast structural health check with exact file links and a clean fix list."
**Words to use:** repository, structural risk, file evidence, remediation order, effort range, ticket backlog, verification seams, CI gates, static analysis, heuristic.
**Words to avoid:** AI-powered audit, bulletproof, guaranteed secure, enterprise-grade, revolutionary, effortless, deep-dive, magic.
**Glossary:**
| Term | Meaning |
|---|---|
| Free browser scan | Client-side check of up to 40 sampled files via GitHub's public API |
| Full-tree report | Automated A$79 server-side analysis reading up to 1,500 text files from the repo tarball |
| Engineering ticket backlog | Ordered Wave 1 to 3 Markdown task list with `Blocked by` edges and acceptance criteria |
| Seam | Module boundary where external I/O or callers connect and can be tested in isolation |

## Brand Voice
| Attribute | Means | Doesn't mean | Example line |
|---|---|---|---|
| Plain and factual | Active sentences (ASD-STE100 style), short words, exact counts | Sales fluff, dramatic fragments, or fake certainty | "The free scan reads up to 40 files to show immediate problems." |
| Evidence-led | Every claim names files, counts, or explicit limits | Vague scores or generic advice | "Every finding links to the files behind it." |
| Proportionate | States both what a check found and what it missed | Marketing static heuristics as a security guarantee | "Slopcheck is a static heuristic scan, not a security audit." |

**Tone by context:**
- Support: Direct, factual, states refund or fix timeline clearly.
- Launch: Show real teardown numbers and sample outputs rather than adjectives.
- Errors: State what failed, why, and the next concrete step.
- Sales: Compare Free vs A$79 vs A$490 plainly with real deliverable previews.
- Social: Share specific findings from public teardowns (for example `Axion-AU/zetto`).
**Terms we own:** Slopcheck, Wave 1 to 3 backlog, structural risk scan.
**Never use (and why):** "secure", "safe", "certified", "guaranteed production-ready" (overstates static analysis and creates liability); em-dashes and stacked AI contrast phrases (undermine credibility with technical buyers).

## Proof Points
**Metrics:**
- 11 deterministic structural checks shared across browser, CI Action, and paid Worker.
- Free scan reads up to 40 files (600 KB cap); A$79 paid report reads up to 1,500 files (8 MB cap) plus CI, architecture, and lockfile inventory.
**Public teardowns:**
- Live teardown of Axion Ventures' own repository `Axion-AU/zetto` (scored 19/100 on 5 December 2026) at `/teardowns/zetto/`.
- Live synthetic sample output generated from `test/fixtures/messy-repo` at `/sample-report/`.
**Value themes:**
| Theme | Proof |
|---|---|
| Checkable evidence | Clickable GitHub file URLs on every finding and evidence list on every ticket |
| Actionable output | Wave 1 to 3 Markdown backlog with `Blocked by` dependencies and coding-agent prompts |
| Honest boundaries | Per-finding `Confidence` and `Limitation` fields plus automatic refund on failed builds |

## Goals
**Business goal:** Generate self-serve A$79 automated report sales from agencies, tech leads, and founders without requiring Ethan's calendar.
**Conversion action:** Primary: run a free browser scan (`Scan repo`). Commercial: purchase the A$79 automated report + backlog via Stripe (`Buy the report (A$79)`).
**Current metrics:** Baseline established in `docs/acquisition-plan.md` (target: 400+ completed scans and first organic paid reports by Week 8).

## Learnings
*Decisions and tested lessons. Newest first. Keep it to about 20 active entries.*
| Date | Learning | Evidence | Applies to | Status |
|---|---|---|---|---|

## Changelog
*Newest first. One line per revision: what changed and why.*
- v1 (2026-12-05) - Initial context drafted from codebase, commercial model, user journey, and upgraded A$79 PDF + Markdown backlog offer.
