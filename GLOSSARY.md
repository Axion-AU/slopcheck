# Slopcheck Glossary

Core domain terms used across the web scanner, automated report, and engineering backlog.

- **Free browser scan**: Client-side static scan that reads up to 40 sampled files (80 KB each, 600 KB total) from the default branch of a public GitHub repository through GitHub's public API.
- **Full-tree report**: Automated A$79 deliverable generated server-side from the repository tarball (up to 1,500 text files, 256 KB per file, 8 MB total text) and delivered by email as a PDF and Markdown backlog.
- **Finding**: One observed static-analysis signal carrying five fields: what was checked, why it matters, confidence (`high`, `medium`, `low`), limitation, and file evidence.
- **Risk score**: Weighted integer summary (`0` to `100`) used to order urgency across scans. High-severity findings floor the visual tone at `medium` even when total points are low.
- **Remediation wave**: Dependency-ordered grouping in the ticket backlog. Wave 1 stops immediate risk, Wave 2 locks down CI and test verification seams, and Wave 3 deepens module boundaries and surface hygiene.
- **Ticket (`SLOP-NN`)**: Vertical work unit containing `Blocked by` dependencies, effort range in hours, file evidence paths, verifiable acceptance criteria, and a coding-agent prompt.
- **Seam / Adapter**: Module boundary where an external dependency (HTTP client, GitHub API, Stripe, R2 storage) is isolated behind a small domain interface so business logic can be tested with an in-memory fake.
- **Deep module**: Module with a small, clear public interface that hides significant implementation complexity without leaking transport details or splitting cohesive logic into pass-through wrappers.
