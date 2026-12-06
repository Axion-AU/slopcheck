# Ship Readiness: who it is for and why it exists

## The one user

**Priya, principal of a six-person digital agency in Melbourne.**

A prospective client arrives with an app built quickly and cheaply, usually by an
AI-assisted offshore shop or a founder with Cursor. The client wants Priya to
maintain it, or to quote a rebuild. Priya has one week of unpaid discovery to
decide whether this codebase is a going concern or a liability, and she needs
something she can forward to a non-technical client that justifies her quote.

She is not looking for a security audit. She is looking for the structural
problems that make a codebase expensive to own: no tests, type checking
switched off, secrets in the repo, generated code committed, no reproducible
install.

## What Ship Readiness has to do for her

1. Take a public GitHub repository and produce a result in under a minute,
   without signup.
2. Name the specific files behind each finding, so the result is checkable
   rather than a vibe.
3. State, for every finding, what was checked, why it matters, and how confident
   the tool is. Priya forwards this to a client; she cannot defend hand-waving.
4. Give her a link she can paste into an email or a proposal.
5. Offer a paid next step that is useful without a human in the loop: a full
   written report with a remediation order and effort estimate, delivered
   automatically.

## What the page must not do

- It must not imply the score is a probability of failure, a security rating or
  a substitute for review. The score is an ordering device; the findings are
  the product.
- It must not carry checks that cannot be explained in one sentence and tied to
  an observed file. Vibes-based checks dilute the defensible ones.
- It must not lead with "human review in three working days". That makes the
  business dependent on one person's calendar. The paid product is the
  automated report; a human review is an optional add-on, not the offer.
- It must not require an account, an upload, or a backend to produce the free
  scan.

## The job to be done

> "Tell me, in language I can forward to my client, what is structurally wrong
> with this codebase and what it will cost me to own it."

Success for Priya: she opens the report in a client call, clicks through to two
or three files that prove the point, and wins the remediation quote. Success for
Axion: she buys the automated report at least once, and the free scan is
credible enough that she shares the link with the client.
