// Stripe's direct link requires a public GitHub repository. Other results
// start at source intake without passing scanned filenames, URLs or contents.
export function updateResultAssessmentLinks(checkout, intake, mode) {
  const publicRepo = mode === 'github';
  if (checkout) checkout.hidden = !publicRepo;
  if (!intake) return;
  intake.classList.toggle('ghost', publicRepo);
  intake.textContent = publicRepo
    ? 'Multi-repo / ZIP check'
    : mode === 'zip' ? 'Prepare a ZIP assessment' : 'Add source for a report';
}
