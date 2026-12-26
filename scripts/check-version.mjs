// Fails unless APP_VERSION (app.js), SHELL_CACHE (sw.js), package.json and the
// newest changelog.json entry name the same semantic version. Run before each deploy:
//   npm run check-version
import fs from 'node:fs';

const root = new URL('..', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const semver = /^\d+\.\d+\.\d+$/;

const app = read('public/js/app.js').match(/const APP_VERSION = '([^']+)'/)?.[1];
const shell = read('public/sw.js').match(/const SHELL_CACHE = 'op-shell-v([^']+)'/)?.[1];
const pkg = JSON.parse(read('package.json')).version;
const log = JSON.parse(read('public/changelog.json'));
const top = log[0]?.version;

const problems = [];
if (!semver.test(app || '')) problems.push(`APP_VERSION is "${app}", not x.y.z`);
if (shell !== app) problems.push(`SHELL_CACHE is op-shell-v${shell}, APP_VERSION is ${app}`);
if (pkg !== app) problems.push(`package.json says ${pkg}, APP_VERSION is ${app}`);
if (top !== app) problems.push(`the newest changelog entry is ${top}, APP_VERSION is ${app}`);
if (!log[0]?.changes?.length) problems.push(`changelog ${top} has no changes listed`);
const key = (v) => v.split('.').map(Number);
for (let i = 1; i < log.length; i++) {
  const [a, b] = [key(log[i - 1].version), key(log[i].version)];
  const newer = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  if (!semver.test(log[i].version) || newer <= 0) problems.push(`changelog order: ${log[i - 1].version} before ${log[i].version}`);
}

if (problems.length) { console.error('Version check failed:\n  ' + problems.join('\n  ')); process.exit(1); }
console.log(`Version ${app}: app.js, sw.js, package.json and changelog agree (${log.length} entries).`);
