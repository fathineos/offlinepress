// The app's scripts and styles without comments and spare spaces, in place: about a quarter
// less to download. Names stay, so an error's text can still be found in the source.
// Runs while the image is built (Dockerfile), on the image's copy: node scripts/minify.mjs <public folder>
import fs from 'node:fs';
import path from 'node:path';
import { transformSync } from 'esbuild';

const dir = process.argv[2];
if (!dir) { console.error('usage: node scripts/minify.mjs <folder>'); process.exit(2); }
const js = path.join(dir, 'js');
for (const file of [path.join(dir, 'sw.js'), path.join(dir, 'styles.css'), ...fs.readdirSync(js).filter((f) => f.endsWith('.js')).map((f) => path.join(js, f))]) {
  const { code } = transformSync(fs.readFileSync(file, 'utf8'), { loader: path.extname(file).slice(1), minifyWhitespace: true, legalComments: 'none', charset: 'utf8' });
  fs.writeFileSync(file, code);
}
