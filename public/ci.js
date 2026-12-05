/* Copy button helper for the /ci/ workflow snippet page. */
const copyYamlBtn = document.getElementById('copy-yaml-btn');
const copyYamlStatus = document.getElementById('copy-yaml-status');
const ciYaml = document.getElementById('ci-yaml');

if (copyYamlBtn && ciYaml) {
  copyYamlBtn.addEventListener('click', async () => {
    const text = ciYaml.textContent || '';
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'absolute';
      ta.style.left = '-9999px';
      document.body.append(ta);
      ta.select();
      copied = document.execCommand('copy');
      ta.remove();
    }
    if (copied) {
      copyYamlBtn.textContent = 'Copied YAML';
      if (copyYamlStatus) copyYamlStatus.textContent = 'Workflow YAML copied.';
      window.setTimeout(() => {
        copyYamlBtn.textContent = 'Copy YAML';
      }, 2400);
    }
  });
}
