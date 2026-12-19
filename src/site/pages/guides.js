import { esc, renderPage, SITE_URL } from "../layout.js";

/** @typedef {import("../guides/registry.js").AssessmentGuide} AssessmentGuide */

/** @type {AssessmentGuide[]} */
export const assessmentGuides = [
  {
    slug: "lovable-code-assessment",
    platform: "lovable",
    status: "published",
    title: "How to assess a Lovable app’s code before launch",
    description: "Export a Lovable project to GitHub or a ZIP, then inspect the source and verify the running app before launch.",
    answer: "Lovable projects can sync to GitHub. Review the connected repository or a downloaded codebase to identify source-level issues, then test the deployed app’s real user flows separately. SlopCheck can assess a public GitHub repository or a local ZIP in your browser.",
    checks: [
      ["Get a copy of your code", "In Lovable, use More → Developer → Git → GitHub to sync the project. Git sync is available on all Lovable plans and creates a private repository by default. Check that the branch and latest changes match what you want to assess. Lovable also offers a direct codebase download on paid plans."],
      ["Keep private code private", "Open the synced repository in GitHub, select the branch you want to check, then choose Code → Download ZIP. Open that ZIP in SlopCheck’s local scanner. You do not need to make the repository public or pay Lovable for a direct download. If the repository is already public, you can use its URL instead. The free scanner assesses one repository at a time."],
      ["Review the evidence and test the live app", "Read the files linked to each finding and check whether the pattern affects your application. Then test authentication, permissions, data changes, payments and recovery in a safe staging environment. A source scan cannot confirm what the running application does."],
    ],
    evidence: "SlopCheck assesses source structure across engineering quality, interface design, copywriting and product simplicity. The free scan covers up to 250 prioritised GitHub files or 500 local ZIP files. It does not run the application, test authentication or authorization, or provide a security audit.",
    sources: [
      { href: "https://docs.lovable.dev/tips-tricks/external-deployment-hosting#get-your-source-code", title: "Lovable’s source export options" },
      { href: "https://docs.github.com/en/repositories/working-with-files/using-files/downloading-source-code-archives", title: "GitHub’s source ZIP instructions" },
    ],
    next: { href: "/guides/production-readiness/", title: "Check production readiness before launch" },
  },
  {
    slug: "replit-app-code-assessment",
    platform: "replit",
    status: "published",
    title: "How to assess a Replit app’s code before you publish",
    description: "Export a Replit project as a ZIP or sync it to GitHub, inspect the source, and verify the published app before launch.",
    answer: "Replit projects use Git for version control and include a Shell, so you can review the same source Replit runs. Download a ZIP or sync to GitHub, scan it for source-level issues, then test the published app’s real user flows separately. The free browser scanner accepts a public repository URL or a local ZIP.",
    checks: [
      ["Get a copy of your code", "Open your Replit project and use the three-dot menu at the top of the file tree to choose Download as zip. If the download fails, open the Shell and run zip -r project.zip ., then download the file. To keep a hosted copy instead, open Tools → Git in the Project Editor and connect GitHub with one-click sync. Check that the branch and latest commit match what you want to assess."],
      ["Keep private code private", "New Replit projects are private, so there is no need to make one public for a review. Open the downloaded ZIP in SlopCheck’s local scanner and the source stays in your browser. If you synced a repository and it is public, you can use its URL instead. Each scan covers a single repository."],
      ["Read the platform configuration", "The .replit file controls the project’s run command, dependencies and environment settings. SlopCheck’s managed-platform check profiles .replit alongside other deployment configuration, so read those findings against the file in your repository rather than assuming the published app behaves the same way."],
      ["Review the evidence and test the published app", "Open the file behind each finding and decide whether the pattern matters in your app. Then exercise the published app with test data: log in as each role, change a record, run a payment, and try recovery. Source alone cannot prove how the running deployment behaves."],
    ],
    evidence: "The scan reads source structure across engineering quality, interface design, copywriting and product simplicity. Limits are 250 prioritised GitHub files or 500 files from a local ZIP. It cannot exercise the app, verify authentication or authorisation, or replace a security audit.",
    sources: [
      { href: "https://docs.replit.com/learn/projects-and-artifacts/version-control.md", title: "Replit’s version control and GitHub sync" },
      { href: "https://docs.replit.com/help/projects-and-files.md", title: "Replit’s project download and export steps" },
      { href: "https://docs.github.com/en/repositories/working-with-files/using-files/downloading-source-code-archives", title: "GitHub’s source ZIP instructions" },
    ],
    next: { href: "/guides/production-readiness/", title: "Check production readiness before launch" },
  },
  {
    slug: "production-readiness",
    platform: null,
    status: "published",
    title: "Production readiness checklist for an AI-built app",
    description: "Check how an AI-built app handles a release, a critical user journey and a failed deployment. Use SlopCheck to collect source evidence before runtime verification.",
    answer: "Before taking real users or payments, prove that you can reproduce a deployment, exercise a critical user journey and recover from a failed release. Run static checks first to find the files and configuration that need inspection, then verify the running behaviour in staging.",
    checks: [
      ["Reproduce the release", "Start from a clean checkout. Follow the README and compare the package manager lockfile, build command and deployment configuration. A missing lockfile or undocumented build step makes the release harder to reproduce."],
      ["Exercise a critical user journey", "Pick the action that creates the most risk for a customer, such as account recovery, payment or data export. Check whether a test asserts the expected result and the failure case. Run it in staging with test data and confirm what a user sees when it fails."],
      ["Rehearse recovery", "Identify the release owner, the previous working deployment and any database changes the release applies. Rehearse the rollback or restoration in staging and record how you would know the system had recovered."],
    ],
    evidence: "The scanner can surface missing test files, apparent workflow gaps and observable dependency configuration. A workflow file alone does not prove that it ran or that a deployment can be rolled back.",
    next: { href: "/guides/codebase-handover/", title: "Review a codebase before handover" },
  },
  {
    slug: "codebase-handover",
    platform: null,
    status: "published",
    title: "AI-built codebase handover checklist",
    description: "Review repository ownership, reproducibility and change risk before you accept an AI-built application from a contractor, agency or previous developer.",
    answer: "Ask for a source export or read access before agreeing to take over an application. Identify who controls the repository and deployment, prove a fresh checkout can run, and trace one change through the code before estimating ongoing work.",
    checks: [
      ["Record who owns each system", "List the repository, hosting account, domain, payment provider and database. For each, record whose organisation controls it, who can grant access and which integrations depend on it. Ask for environment-variable names without requesting credential values."],
      ["Trace one requested change", "Use an actual upcoming change, such as adding a field to a customer form. Trace it from the visible screen to validation, storage and tests. Write down where assumptions are undocumented or the same rule needs changing in multiple places."],
      ["Agree on the evidence for acceptance", "Give each open risk an owner, an affected file or service and an observable acceptance check. Separate work needed to operate the application from improvements that can wait. Confirm deployment access and billing ownership with the current operator."],
    ],
    evidence: "A local ZIP assessment keeps the source in your browser. Compare its evidence with the sample report before choosing deeper analysis. Confirm cloud access, release history and service ownership separately with the current operator.",
    next: { href: "/guides/production-readiness/", title: "Verify production readiness" },
  },
];

/** @param {AssessmentGuide} guide */
export function renderAssessmentGuide(guide) {
  const canonicalPath = `/guides/${guide.slug}/`;
  return renderPage({
    title: `${guide.title} | SlopCheck`,
    description: guide.description,
    activeNav: "/methodology/",
    canonicalPath,
    useReportIntake: guide.slug === "lovable-code-assessment",
    ogType: "article",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "Article",
      headline: guide.title,
      description: guide.description,
      mainEntityOfPage: `${SITE_URL}${canonicalPath}`,
      publisher: { "@id": "https://axionventures.com.au/#organization", "@type": "Organization", name: "Axion Ventures", url: "https://axionventures.com.au" },
      inLanguage: "en-AU",
    },
    mainHtml: `<article class="block wrap narrow">
    <h1>${esc(guide.title)}</h1>
    <p class="lede">${esc(guide.answer)}</p>
    ${guide.checks.map(([heading, text]) => `<section><h2>${esc(heading)}</h2><p>${esc(text)}</p></section>`).join("\n    ")}
    <section>
      <h2>What source inspection can establish</h2>
      <p>${esc(guide.evidence)}</p>
      <nav aria-label="Next steps">
        <a href="/">Run the free assessment</a>
        <a href="/methodology/">Review the scanner’s coverage</a>
        <a href="/sample-report/">Inspect the sample output</a>
        <a href="/guides/">All assessment guides</a>
      </nav>
    </section>
    ${guide.sources?.length ? `<section><h2>Source instructions</h2><ul>${guide.sources.map(({ href, title }) => `<li><a href="${esc(href)}">${esc(title)}</a></li>`).join("")}</ul></section>` : ""}
    <p><a href="${esc(guide.next.href)}">${esc(guide.next.title)}</a></p>
    </article>`,
  });
}

/**
 * A superseded guide stays reachable, points its canonical at the replacement
 * and asks search engines not to index the older page.
 * @param {AssessmentGuide} guide
 * @param {AssessmentGuide} replacement
 */
export function renderConsolidatedGuide(guide, replacement) {
  return renderPage({
    title: `${guide.title} | SlopCheck`,
    description: `This guide has been consolidated into ${replacement.title}.`,
    activeNav: "/methodology/",
    canonicalPath: `/guides/${replacement.slug}/`,
    robots: "noindex,follow",
    mainHtml: `<article class="block wrap narrow">
    <h1>${esc(guide.title)}</h1>
    <p>This guide now lives in <a href="/guides/${esc(replacement.slug)}/">${esc(replacement.title)}</a>.</p>
    </article>`,
  });
}

/** @param {AssessmentGuide[]} guides */
export function renderGuidesIndex(guides) {
  const title = "Assessment guides for AI app builders";
  const description = "Platform-specific and cross-platform guides for reviewing AI-built source before launch, covering Lovable, Replit and production readiness.";
  return renderPage({
    title: `${title} | SlopCheck`,
    description,
    activeNav: "/methodology/",
    canonicalPath: "/guides/",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: title,
      description,
      url: `${SITE_URL}/guides/`,
      publisher: { "@id": "https://axionventures.com.au/#organization", "@type": "Organization", name: "Axion Ventures", url: "https://axionventures.com.au" },
      inLanguage: "en-AU",
    },
    mainHtml: `<section class="block wrap narrow">
    <h1>${esc(title)}</h1>
    <p class="lede">Each guide covers one source review you can do before you publish or hand over an app. Start with the platform you build on, or with the release you are about to make.</p>
    <ul>
    ${guides.map((guide) => `<li><a href="/guides/${esc(guide.slug)}/">${esc(guide.title)}</a></li>`).join("\n    ")}
    </ul>
    <nav aria-label="Next steps">
      <a href="/">Run the free assessment</a>
      <a href="/methodology/">Review the scanner’s coverage</a>
    </nav>
    </section>`,
  });
}
