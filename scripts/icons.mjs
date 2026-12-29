// The app's icons, drawn here and written to public/icons (and public/icons/beta,
// the same mark on a darker red tile). Run after changing the drawing: npm run icons
import fs from 'node:fs';
import sharp from 'sharp';

const PAPER = '#f6f1e7', SHADE = '#e3dccd', INK = '#1f2a37', ACC = '#c8553d', MUTED = '#9aa3ad';
const TILES = { '': INK, beta: '#a8432f' };

// An open paper: a headline and lines on the left page, a download arrow on the right.
const mark = `
  <path d="M72 140l184-52 184 52v262l-184 52-184-52z" fill="${PAPER}"/>
  <path d="M256 88v366l184-52V140z" fill="${SHADE}"/>
  <path d="M112 200l104-28" stroke="${INK}" stroke-width="34" stroke-linecap="round"/>
  <path d="M112 262l104-28M112 314l70-19" stroke="${MUTED}" stroke-width="22" stroke-linecap="round"/>
  <path d="M348 190v138m-50-48 50 50 50-50" stroke="${ACC}" stroke-width="36" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
// The mark, scaled about the middle (maskable and iPhone icons keep it inside their safe area).
const scaled = (k) => `<g transform="translate(256 271) scale(${k}) translate(-256 -271)">${mark}</g>`;
const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${inner}</svg>\n`;

for (const [dir, tile] of Object.entries(TILES)) {
  const out = `public/icons${dir ? '/' + dir : ''}`;
  fs.mkdirSync(out, { recursive: true });
  const rounded = svg(`<rect width="512" height="512" rx="112" fill="${tile}"/>${mark}`);
  const full = (k) => svg(`<rect width="512" height="512" fill="${tile}"/>${scaled(k)}`);
  fs.writeFileSync(`${out}/icon.svg`, rounded);
  const png = (s, size, file) => sharp(Buffer.from(s), { density: 72 * size / 512 * 4 }).resize(size, size).png({ compressionLevel: 9 }).toFile(`${out}/${file}`);
  await png(rounded, 192, 'icon-192.png');
  await png(rounded, 512, 'icon-512.png');
  await png(full(0.8), 512, 'icon-maskable-512.png'); // Android crops to a circle or squircle
  await png(full(0.86), 180, 'apple-touch-icon.png'); // iOS rounds the corners itself
  console.log('icons:', out);
}
