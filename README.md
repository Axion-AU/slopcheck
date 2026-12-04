# Slopcheck

A free, browser-only risk scan for fast-built (usually AI-assisted) web applications.

Enter a public GitHub repository. Slopcheck reads the file tree and samples up to 40
source and configuration files, then checks for 15 patterns that correlate with a
codebase that is expensive to change: absent tests, disabled type checks, committed
secrets and environment files, placeholder content, committed build output, missing
lockfiles and unsafe HTML injection.

- No backend. No account. Nothing is uploaded. Repository data goes to GitHub only.
- It is a heuristic scan, not a security audit. See "What it cannot do" on the page.
- Paid human review is offered at A$490 + GST through Axion Ventures.

Run locally: any static file server, e.g. `python3 -m http.server`.

Maintained by Axion Ventures, Melbourne. ABN 31 279 957 127.
