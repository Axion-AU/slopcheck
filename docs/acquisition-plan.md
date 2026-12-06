# Acquisition plan

## Who is being reached, and what they type

| Buyer | Search or community intent | Where they are |
|---|---|---|
| Agency principal inheriting an AI-built app | "code review before taking over project", "technical due diligence codebase" | Google, LinkedIn, agency Slack/Discord groups |
| Non-technical founder who paid for an MVP | "is my app secure", "AI generated code quality", "check my github repo" | Google, Reddit, X, ChatGPT/Perplexity |
| Developer asked to rescue a vibe-coded app | "signs of ai generated code", "vibe coding problems", "clean up ai codebase" | GitHub, Hacker News, r/webdev, r/ExperiencedDevs |

The free scan is the entry point. Everything below points at one URL, and the
scan result is the sharing unit.

## Channels, in order of expected return

### 1. SEO: intent pages, not a homepage
Six pages, each answering one query and ending in the scanner with the input
focused:

- `/check/` — "free GitHub repository risk check" (transactional)
- `/ai-code-review/` — "AI generated code review" (commercial)
- `/technical-due-diligence/` — "codebase due diligence checklist" (commercial)
- `/vibe-coding-risks/` — "vibe coding risks" (informational, top of funnel)
- `/nextjs-code-review/`, `/lovable-app-review/`, `/bolt-app-review/` — stack
  and tool specific, where the volume actually is
- `/findings/no-tests/` etc. — one page per check, the evidence and the fix

Each page: the query in the H1, a worked example with a real (permissioned or
public) repository, the limitation stated, and a scanner embedded. No blog
sprawl.

Metrics: Search Console impressions and clicks, position for the six head
terms, scan starts from organic, scans completed, share-link copies.

### 2. AI answer engines
`/llms.txt` plus short, factual answer pages ("How do I check if an AI-built app
is safe?", "What are the signs of a low-quality AI codebase?") written so a
model can quote them with attribution. Target being cited, not ranking.

Metrics: sessions with referrer `chatgpt.com`, `perplexity.ai`, `copilot.microsoft.com`;
branded search volume in Search Console; manual monthly check of five prompts.

### 3. GitHub
A public `shipreadiness-action` that runs the same analysis in CI and comments on a
pull request. Free, MIT, no signup. The Action links to the hosted scanner for
the full report. Also a `shipreadiness` topic and a "scan this repo" badge.

Metrics: Action installs (GitHub Marketplace), weekly workflow runs, referral
clicks to the site, stars.

### 4. Developer communities
Show HN launch ("Ship Readiness: a free risk scan for AI-built codebases"), one
considered post each in r/webdev, r/agency and r/ExperiencedDevs only where
self-promotion rules allow, and answers in threads about inheriting AI code.
No bulk DMs.

Metrics: referral sessions per source, scan completion rate, comments that
quote a specific finding, negative-flag rate (deletions, bans).

### 5. Directories and listings
Product Hunt, AlternativeTo (as an alternative to paid code-review services),
AI tool directories, Cloudflare showcase, Australian startup directories.

Metrics: referral sessions, activation rate from each listing.

### 6. Content with a reason to exist
One teardown per fortnight of a public AI-built repository: what the scan
found, what it means, what the fix order is. This is the SEO and community
fuel at the same time. Anonymise client work; only public repos otherwise.

## Funnel and targets

Visit → scan started → scan completed → share link copied → report interest →
report paid.

Eight week evaluation, because every channel here costs time and A$0 cash:

| Metric | Week 4 floor | Week 8 target |
|---|---|---|
| Organic sessions | 150 | 600 |
| Scans completed | 80 | 400 |
| Completion rate (started → completed) | 55% | 70% |
| Share-link copies | 5% of results | 12% |
| Report interest emails | 10 | 40 |
| Paid reports (once payment is live) | 0 | 2 |
| AI-engine referrals | any | 5% of sessions |

## Decision rule at week 8

- **Continue** if at least two paid reports, or 40+ interest emails and a
  completion rate above 60%. Double down on the two channels with the lowest
  cost per completed scan.
- **Iterate** if traffic arrives but completion is under 50%: the problem is the
  product or the page, not the channel.
- **Stop** if under 200 completed scans and under 10 interest emails. The
  problem is not reachable at zero spend, and the microventure is retired.

No paid acquisition until one organic report has been sold.
