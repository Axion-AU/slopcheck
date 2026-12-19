/* Typed guide registry.
 *
 * Guides are data. The build renders only entries that pass validation and
 * publication eligibility, so an unsupported platform, a duplicate slug, a
 * second guide for the same platform or an unpublished draft cannot silently
 * produce a thin or competing page. Exclusions carry a reason and are logged.
 */

/** @typedef {"lovable" | "bolt" | "replit"} GuidePlatform */
/** @typedef {"published" | "draft" | "retired"} GuideStatus */

/**
 * @typedef {Object} GuideSource
 * @property {string} href
 * @property {string} title
 */

/**
 * @typedef {Object} AssessmentGuide
 * @property {string} slug
 * @property {GuidePlatform | null} platform
 * @property {GuideStatus} status
 * @property {string} title
 * @property {string} description
 * @property {string} answer
 * @property {Array<[string, string]>} checks
 * @property {string} evidence
 * @property {GuideSource[]} [sources]
 * @property {{ href: string, title: string }} next
 * @property {string} [supersedes]
 */

/**
 * @typedef {Object} GuideExclusion
 * @property {string} slug
 * @property {string} reason
 */

/**
 * @typedef {Object} GuideSelection
 * @property {AssessmentGuide[]} published
 * @property {Array<{ guide: AssessmentGuide, replacedBy: AssessmentGuide }>} consolidated
 * @property {GuideExclusion[]} excluded
 */

/** @typedef {"framework" | "weakness" | "comparison" | "catalogue"} GuideCandidateKind */

/**
 * @typedef {Object} GuideCandidate
 * @property {GuideCandidateKind} kind
 * @property {string} slug
 * @property {string} workingTitle
 * @property {string} need
 * @property {string} evidenceRequired
 * @property {"candidate"} status
 */

export const SUPPORTED_PLATFORMS = Object.freeze(["lovable", "bolt", "replit"]);
export const GUIDE_STATUSES = Object.freeze(["published", "draft", "retired"]);

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HTTPS_URL = /^https:\/\/[^\s]+$/;

/**
 * Validate one guide entry against the registry contract.
 * @param {unknown} guide
 * @returns {string[]} human-readable errors, empty when valid
 */
export function validateGuide(guide) {
  if (!guide || typeof guide !== "object" || Array.isArray(guide)) return ["entry is not an object"];
  const errors = [];
  if (typeof guide.slug !== "string" || !SLUG.test(guide.slug)) errors.push("slug must be kebab-case");
  if (guide.platform !== null && !SUPPORTED_PLATFORMS.includes(guide.platform)) {
    errors.push(`unsupported platform: ${String(guide.platform)}`);
  }
  if (!GUIDE_STATUSES.includes(guide.status)) errors.push(`unknown status: ${String(guide.status)}`);
  for (const field of ["title", "description", "answer", "evidence"]) {
    if (typeof guide[field] !== "string" || !guide[field].trim()) errors.push(`${field} is required`);
  }
  if (typeof guide.title === "string" && guide.title.length > 90) errors.push("title is longer than 90 characters");
  if (typeof guide.description === "string" && (guide.description.length < 40 || guide.description.length > 170)) {
    errors.push("description must be 40 to 170 characters");
  }
  if (!Array.isArray(guide.checks) || guide.checks.length < 2 || guide.checks.length > 5) {
    errors.push("checks must hold 2 to 5 entries");
  } else {
    guide.checks.forEach((check, index) => {
      if (!Array.isArray(check) || check.length !== 2 || typeof check[0] !== "string" || typeof check[1] !== "string" || !check[0].trim() || !check[1].trim()) {
        errors.push(`check ${index + 1} must be [heading, text]`);
      }
    });
  }
  if (!guide.next || typeof guide.next.href !== "string" || !guide.next.href.startsWith("/") || typeof guide.next.title !== "string" || !guide.next.title.trim()) {
    errors.push("next must hold a site href and title");
  }
  if (guide.sources !== undefined) {
    if (!Array.isArray(guide.sources)) {
      errors.push("sources must be an array");
    } else {
      guide.sources.forEach((source, index) => {
        if (!source || typeof source.href !== "string" || !HTTPS_URL.test(source.href) || typeof source.title !== "string" || !source.title.trim()) {
          errors.push(`source ${index + 1} must hold an https href and title`);
        }
      });
    }
  }
  if (guide.platform && (!Array.isArray(guide.sources) || guide.sources.length === 0)) {
    errors.push("a platform guide needs at least one source");
  }
  if (guide.supersedes !== undefined && (typeof guide.supersedes !== "string" || !SLUG.test(guide.supersedes) || guide.supersedes === guide.slug)) {
    errors.push("supersedes must name another guide slug");
  }
  return errors;
}

/**
 * Split authored guides into the pages the build may publish, consolidated
 * stubs for superseded guides, and excluded entries with their reasons.
 * @param {unknown[]} guides
 * @returns {GuideSelection}
 */
export function selectGuides(guides) {
  /** @type {GuideExclusion[]} */
  const excluded = [];
  /** @type {AssessmentGuide[]} */
  const valid = [];
  const seenSlugs = new Set();

  for (const guide of Array.isArray(guides) ? guides : []) {
    const slug = guide && typeof guide.slug === "string" ? guide.slug : "(no slug)";
    const errors = validateGuide(guide);
    if (errors.length) {
      excluded.push({ slug, reason: errors.join("; ") });
      continue;
    }
    if (seenSlugs.has(guide.slug)) {
      excluded.push({ slug, reason: "duplicate slug" });
      continue;
    }
    seenSlugs.add(guide.slug);
    valid.push(guide);
  }

  const bySlug = new Map(valid.map((guide) => [guide.slug, guide]));
  const replacedSlugs = new Set();
  /** @type {Array<{ guide: AssessmentGuide, replacedBy: AssessmentGuide }>} */
  const consolidated = [];
  for (const guide of valid) {
    if (!guide.supersedes || guide.status !== "published") continue;
    const target = bySlug.get(guide.supersedes);
    if (!target) {
      excluded.push({ slug: guide.supersedes, reason: `superseded by ${guide.slug} but not present` });
      continue;
    }
    if (replacedSlugs.has(target.slug)) continue;
    replacedSlugs.add(target.slug);
    consolidated.push({ guide: target, replacedBy: guide });
  }

  /** @type {AssessmentGuide[]} */
  const published = [];
  const coveredPlatforms = new Set();
  for (const guide of valid) {
    if (replacedSlugs.has(guide.slug)) continue;
    if (guide.status !== "published") {
      excluded.push({ slug: guide.slug, reason: `status is ${guide.status}` });
      continue;
    }
    if (guide.platform) {
      if (coveredPlatforms.has(guide.platform)) {
        excluded.push({ slug: guide.slug, reason: `duplicate platform coverage: ${guide.platform}` });
        continue;
      }
      coveredPlatforms.add(guide.platform);
    }
    published.push(guide);
  }

  return { published, consolidated, excluded };
}

/**
 * Ideas that stay out of the build until evidence promotes them. A candidate is
 * never a page: it records the need and the evidence that would justify it.
 * @type {GuideCandidate[]}
 */
export const guideCandidates = [
  {
    kind: "framework",
    slug: "nextjs-app-router-assessment",
    workingTitle: "Assessing a Next.js App Router project",
    need: "Framework layout changes which files carry routing, data and rendering logic.",
    evidenceRequired: "A validated scanner signal for App Router files and a real buyer query.",
    status: "candidate",
  },
  {
    kind: "weakness",
    slug: "missing-test-suite-assessment",
    workingTitle: "What a missing test suite hides",
    need: "A weakness guide explains one recurring finding instead of one platform.",
    evidenceRequired: "Finding volume across assessed repositories showing the weakness is common.",
    status: "candidate",
  },
  {
    kind: "comparison",
    slug: "lovable-and-replit-source-review",
    workingTitle: "Lovable and Replit for source review",
    need: "Buyers choose a builder before they think about code review.",
    evidenceRequired: "Both platform guides published and distinct search demand for the comparison.",
    status: "candidate",
  },
  {
    kind: "catalogue",
    slug: "ai-app-builder-guide-catalogue",
    workingTitle: "AI app builder assessment guides",
    need: "A catalogue page routes buyers once several platform guides exist.",
    evidenceRequired: "Three or more published platform guides with unique content.",
    status: "candidate",
  },
];

/**
 * @param {GuideCandidate[]} [candidates]
 * @returns {GuideCandidate[]}
 */
export function selectGuideCandidates(candidates = guideCandidates) {
  return candidates.filter((candidate) => candidate.status === "candidate");
}
