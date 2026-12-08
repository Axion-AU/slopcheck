// Standalone network smoke check for the legacy 40-file two-repository merge
// algorithm retained in src/analysis.js. It is NOT the reconciled free-scanner
// architecture: the browser app assesses one repository or one ZIP, and
// multi-repository system analysis runs through src/ingestion/ and
// src/project/ on the paid tier. Kept as a comparison utility only; no npm
// script or CI job depends on it, and it needs live GitHub access.
import { parseRepo, pickFiles, analyse } from '../src/analysis.js';

const [a, b] = process.argv.slice(2);
const MAX = 40;

async function gh(path) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'slopcheck-verify' },
  });
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

async function readRepo(slug) {
  const parsed = parseRepo(slug);
  const meta = await gh(`/repos/${parsed.owner}/${parsed.repo}`);
  const branch = meta.default_branch || 'HEAD';
  const tree = await gh(`/repos/${parsed.owner}/${parsed.repo}/git/trees/${branch}?recursive=1`);
  const paths = tree.tree.filter((e) => e.type === 'blob').map((e) => e.path);
  return { parsed, branch, paths, truncated: !!tree.truncated };
}

async function sample(repo, chosen) {
  const files = {};
  let bytes = 0;
  for (const path of chosen) {
    const url = `https://raw.githubusercontent.com/${repo.parsed.owner}/${repo.parsed.repo}/${repo.branch}/${path.split('/').map(encodeURIComponent).join('/')}`;
    const res = await fetch(url, { headers: { 'user-agent': 'slopcheck-verify' } });
    if (!res.ok) continue;
    const text = await res.text();
    files[path] = text;
    bytes += text.length;
  }
  return { files, bytes };
}

const scans = [await readRepo(a), await readRepo(b)];
const picks = scans.map((s) => pickFiles(s.paths));
const share = Math.ceil(MAX / picks.length);
const allocated = picks.map((p) => p.slice(0, share));
let remaining = MAX - allocated.reduce((n, l) => n + l.length, 0);
for (let i = 0; i < picks.length && remaining > 0; i += 1) {
  const extra = picks[i].slice(allocated[i].length, allocated[i].length + remaining);
  allocated[i] = allocated[i].concat(extra);
  remaining -= extra.length;
}

const mergedPaths = [];
const mergedFiles = {};
let bytesRead = 0;

for (let i = 0; i < scans.length; i += 1) {
  const scan = scans[i];
  const prefix = i === 0 ? '' : `${scan.parsed.repo}/`;
  mergedPaths.push(...scan.paths.map((p) => prefix + p));
  const got = await sample(scan, allocated[i]);
  bytesRead += got.bytes;
  for (const [path, text] of Object.entries(got.files)) mergedFiles[prefix + path] = text;
}

const analysis = analyse({ meta: { truncated: scans.some((s) => s.truncated) }, paths: mergedPaths, files: mergedFiles });

console.log('repos          ', scans.map((s) => `${s.parsed.owner}/${s.parsed.repo}`).join(' + '));
console.log('paths          ', mergedPaths.length);
console.log('sampled files  ', Object.keys(mergedFiles).length, `(${allocated.map((l) => l.length).join(' + ')})`);
console.log('bytes read     ', bytesRead);
console.log('score / grade  ', analysis.score, JSON.stringify(analysis.grade && analysis.grade.label));
console.log('findings       ', analysis.findings.length);
for (const f of analysis.findings) {
  const ev = (f.evidence || []).map((e) => (typeof e === 'string' ? e : e.path)).slice(0, 2);
  console.log(`  ${f.severity.padEnd(6)} ${f.id.padEnd(24)} ${ev.join(', ') || '-'}`);
}
const prefixed = Object.keys(mergedFiles).filter((p) => p.includes('/'));
console.log('second-repo files present:', prefixed.length > 0 ? 'yes' : 'no');
