// The app's icons, drawn here and written to public/icons (and public/icons/beta,
// the same mark on a darker red tile), with iPhone and iPad startup screens.
// Run after changing the drawing: npm run icons
import crypto from 'node:crypto';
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
// Apple screens: [CSS width, CSS height, pixel ratio], portrait.
const SCREENS = [
  [440, 956, 3], [402, 874, 3], [430, 932, 3], [393, 852, 3], [428, 926, 3], [390, 844, 3], [375, 812, 3],
  [414, 896, 3], [414, 896, 2], [414, 736, 3], [375, 667, 2], [320, 568, 2],
  [1032, 1376, 2], [1024, 1366, 2], [834, 1210, 2], [834, 1194, 2], [820, 1180, 2], [834, 1112, 2], [810, 1080, 2], [768, 1024, 2], [744, 1133, 2],
];
const splash = (W, H, tile, beta) => {
  const u = Math.min(W, H) / 390; // the size it's drawn at on a 390-wide phone
  const m = 150 * u, cx = W / 2, cy = H / 2 - 40 * u;
  const name = `<text x="${cx}" y="${cy + m * 0.62 + 44 * u}" text-anchor="middle" font-family="Literata, 'Noto Serif', Georgia, 'DejaVu Serif', serif" font-weight="700" font-size="${36 * u}" fill="${PAPER}">Offline<tspan fill="${beta ? PAPER : '#e07a62'}">Press</tspan></text>`;
  const tag = beta ? `<rect x="${cx - 34 * u}" y="${cy + m * 0.62 + 64 * u}" width="${68 * u}" height="${24 * u}" rx="${5 * u}" fill="${PAPER}"/>
    <text x="${cx}" y="${cy + m * 0.62 + 81 * u}" text-anchor="middle" font-family="'DejaVu Sans', sans-serif" font-weight="700" font-size="${14 * u}" letter-spacing="${u}" fill="${tile}">BETA</text>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${tile}"/>
    <g transform="translate(${cx - m / 2} ${cy - m / 2}) scale(${m / 512})">${mark}</g>${name}${tag}</svg>`;
};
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
  // iPhone and iPad startup screens (design C): the mark and the name on the tile's colour;
  // beta's with a BETA tag. One per screen (CSS size × pixel ratio, portrait; iPads also landscape).
  for (const [w, h, r] of SCREENS) {
    for (const land of r === 2 && w >= 744 ? [false, true] : [false]) {
      const [W, H] = land ? [h * r, w * r] : [w * r, h * r];
      await sharp(Buffer.from(splash(W, H, tile, dir === 'beta'))).png({ compressionLevel: 9 }).toFile(`${out}/splash-${W}x${H}.png`);
    }
  }
  console.log('icons:', out);
}

// The Android app's startup screen: the same, small enough for the circle the system shows of it
// (192 of the picture's 288 dp).
const opening = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 288 288">
  <g transform="translate(144 122) scale(.24) translate(-256 -271)">${mark}</g>
  <text x="144" y="201" text-anchor="middle" font-family="Literata, 'Noto Serif', Georgia, 'DejaVu Serif', serif" font-weight="700" font-size="20" fill="${PAPER}">Offline<tspan fill="#e07a62">Press</tspan></text></svg>`;
for (const [name, k] of [['mdpi', 1], ['hdpi', 1.5], ['xhdpi', 2], ['xxhdpi', 3], ['xxxhdpi', 4]]) {
  const dir = `apps/android/src/main/res/drawable-${name}`;
  fs.mkdirSync(dir, { recursive: true });
  await sharp(Buffer.from(opening), { density: 72 * k }).resize(288 * k, 288 * k).webp({ lossless: true }).toFile(`${dir}/opening.webp`);
}

// The startup screens' <link> tags, between the markers in index.html.
const tags = SCREENS.flatMap(([w, h, r]) => (r === 2 && w >= 744 ? ['portrait', 'landscape'] : ['portrait']).map((o) => {
  const [W, H] = o === 'landscape' ? [h * r, w * r] : [w * r, h * r];
  return `  <link rel="apple-touch-startup-image" href="icons/splash-${W}x${H}.png" media="(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${r}) and (orientation: ${o})">`;
}));
const index = fs.readFileSync('public/index.html', 'utf8');
fs.writeFileSync('public/index.html', index.replace(/(  <!-- startup screens: npm run icons -->\n)[\s\S]*?(  <!-- \/startup screens -->)/, `$1${tags.join('\n')}\n$2`));

// Each icon's address carries a stamp of its contents (?v=…), so a changed icon has a new
// address: browsers and installed apps may keep the old picture as long as it stays the same.
const stamp = (file) => {
  const hash = crypto.createHash('sha256');
  for (const f of [file, file.replace('icons/', 'icons/beta/')]) hash.update(fs.readFileSync(`public/${f}`)); // beta serves its own at the same address
  return `${file}?v=${hash.digest('hex').slice(0, 8)}`;
};
for (const file of ['public/manifest.webmanifest', 'public/index.html']) {
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, text.replace(/(icons\/(?:icon|apple-touch)[\w-]*\.(?:png|svg))(?:\?v=\w+)?/g, (_, f) => stamp(f)));
}
