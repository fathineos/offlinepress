// Every UI string the app wraps in t() / t.n() / t.parts() must have a Greek
// entry in public/js/i18n.js (and later, every other language there).
//   npm run check-i18n            lists missing and unused entries
//   npm run check-i18n -- --keys  prints every key (to start a new language)
import fs from 'node:fs';

const files = ['public/js/app.js', 'public/js/admin.js', 'public/js/sync.js', 'public/js/i18n.js'];
const str = String.raw`'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"`;
const unq = (m, i) => (m[i] ?? m[i + 1]).replace(/\\(.)/g, '$1');
const keys = new Set();
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  for (const m of src.matchAll(new RegExp(String.raw`\bt(?:\.parts)?\(\s*(?:${str})`, 'g'))) keys.add(unq(m, 1));
  for (const m of src.matchAll(new RegExp(String.raw`\bt\.n\([^,]+,\s*(?:${str})\s*,\s*(?:${str})`, 'g'))) { keys.add(unq(m, 1)); keys.add(unq(m, 3)); }
  // Labels looked up later with t(LABEL[x]).
  for (const m of src.matchAll(/_LABEL = \{([^}]*)\}/g)) for (const v of m[1].matchAll(new RegExp(String.raw`:\s*(?:${str})`, 'g'))) keys.add(unq(v, 1));
}
if (process.argv.includes('--keys')) { for (const k of [...keys].sort()) console.log(k); process.exit(0); }

globalThis.self = globalThis;
Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en'] }, configurable: true });
globalThis.localStorage = { getItem: () => null };
await import('../public/js/i18n.js');
let bad = 0;
for (const [lang, dict] of Object.entries(self.OPI18N.dicts)) {
  const missing = [...keys].filter((k) => !(k in dict));
  const unused = Object.keys(dict).filter((k) => !keys.has(k));
  const holes = [...keys].filter((k) => k in dict).filter((k) => {
    const want = new Set(k.match(/\{\w+\}/g) || []), got = new Set(dict[k].match(/\{\w+\}/g) || []);
    return want.size !== got.size || [...want].some((x) => !got.has(x));
  });
  for (const k of missing) console.log(`${lang}: missing  ${JSON.stringify(k)}`);
  for (const k of holes) console.log(`${lang}: placeholders differ  ${JSON.stringify(k)} → ${JSON.stringify(dict[k])}`);
  for (const k of unused) console.log(`${lang}: unused   ${JSON.stringify(k)}`);
  bad += missing.length + holes.length;
  console.log(`${lang}: ${keys.size - missing.length}/${keys.size} translated${unused.length ? `, ${unused.length} unused` : ''}`);
}
process.exit(bad ? 1 : 0);
