/**
 * The native app's Greek texts, from the web app's dictionary (public/js/i18n.js), so that both say
 * the same: node apps/strings.mjs writes Greek.kt; with --check it only says whether it's up to date.
 * Texts only the native app has are below. One missing in both fails.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const here = import.meta.dirname, src = path.join(here, 'shared/src'), out = path.join(src, 'commonMain/kotlin/app/offlinepress/Greek.kt');
const own = JSON.parse(fs.readFileSync(path.join(here, 'greek.json'), 'utf8'));
const code = fs.readFileSync(path.join(here, '../public/js/i18n.js'), 'utf8');
const web = vm.runInNewContext('(' + /const el = (\{[\s\S]*?\n {2}\});/.exec(code)[1] + ')');

const used = new Set(['Articles', 'Podcasts', 'Video']); // used through a list (KINDS)
const files = fs.readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.kt') && !f.endsWith('Greek.kt'));
const STRING = '"((?:[^"\\\\]|\\\\.)*)"';
for (const f of files) {
  const text = fs.readFileSync(path.join(src, f), 'utf8');
  for (const m of text.matchAll(new RegExp(`\\bt\\(${STRING}`, 'g'))) used.add(JSON.parse(`"${m[1]}"`));
  for (const m of text.matchAll(new RegExp(`\\btn\\([^"]*?${STRING}, ${STRING}`, 'g'))) { used.add(JSON.parse(`"${m[1]}"`)); used.add(JSON.parse(`"${m[2]}"`)); }
}
const missing = [...used].filter((s) => !own[s] && !web[s]);
const holes = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
const wrong = [...used].filter((s) => (own[s] || web[s]) && holes(own[s] || web[s]) !== holes(s));
for (const s of missing) console.log('missing: ' + JSON.stringify(s));
for (const s of wrong) console.log('placeholders differ: ' + JSON.stringify(s));
for (const s of Object.keys(own)) if (!used.has(s)) console.log('not used: ' + JSON.stringify(s));
const quote = (s) => JSON.stringify(s).replace(/\$/g, '\\$');
const kt = 'package app.offlinepress\n\n// Made by apps/strings.mjs: change the texts there, or in the web app\'s dictionary.\ninternal val GREEK: Map<String, String> = mapOf(\n'
  + [...used].filter((s) => own[s] || web[s]).sort().map((s) => `    ${quote(s)} to ${quote(own[s] || web[s])},\n`).join('') + ')\n';
const stale = kt !== (fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '');
if (process.argv.includes('--check')) { if (stale) console.log('Greek.kt is out of date: run node apps/strings.mjs'); } else fs.writeFileSync(out, kt);
console.log(`${used.size - missing.length}/${used.size} translated`);
process.exit(missing.length || wrong.length || (stale && process.argv.includes('--check')) ? 1 : 0);
