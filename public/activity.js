(function () {
  'use strict';
  var count = document.getElementById('assessment-activity-count');
  var label = document.getElementById('assessment-activity-label');
  if (!count || !label) return;
  fetch('/api/assessment-activity').then(function (response) {
    if (!response.ok) return null;
    return response.json();
  }).then(function (activity) {
    if (!Number.isSafeInteger(activity?.reportsGenerated)) return;
    var baseline = 1 + Number(count.dataset.researchAssessments);
    count.textContent = new Intl.NumberFormat('en-AU').format(baseline + activity.reportsGenerated);
    label.textContent = 'assessments recorded, including examples and benchmarks';
  }).catch(function () {});
})();
