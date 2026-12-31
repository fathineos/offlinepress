import { JSDOM, VirtualConsole } from 'jsdom';
import { Readability } from '@mozilla/readability';
import createDOMPurify from 'dompurify';
import { hash, isThemeImage, samePictureKey } from './util.js';

const quiet = new VirtualConsole(); // swallow CSS parse errors etc.

const purifyWindow = new JSDOM('').window;
const DOMPurify = createDOMPurify(purifyWindow);

const LAZY_ATTRS = ['data-src', 'data-lazy-src', 'data-original', 'data-lazy', 'data-url'];

/** Pick the largest candidate out of a srcset string. */
function bestFromSrcset(srcset) {
  let best = null, bestW = -1;
  for (const part of srcset.split(',')) {
    const [u, d] = part.trim().split(/\s+/);
    if (!u) continue;
    const w = d ? parseFloat(d) * (d.endsWith('x') ? 1000 : 1) : 0;
    if (w > bestW) { best = u; bestW = w; }
  }
  return best;
}

/** Make lazy-loaded images real before Readability decides what to keep. */
function fixLazyImages(doc) {
  for (const img of doc.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    const placeholder = !src || src.startsWith('data:') || /blank|placeholder|spacer|lazy/i.test(src);
    const lazy = LAZY_ATTRS.map((a) => img.getAttribute(a)).find(Boolean);
    const set = img.getAttribute('data-srcset') || img.getAttribute('srcset');
    if (placeholder && lazy) img.setAttribute('src', lazy);
    else if (placeholder && set) img.setAttribute('src', bestFromSrcset(set));
  }
  // <picture><source srcset> without a usable <img src>
  for (const pic of doc.querySelectorAll('picture')) {
    const img = pic.querySelector('img');
    const source = pic.querySelector('source[srcset], source[data-srcset]');
    if (img && source && !img.getAttribute('src')) {
      img.setAttribute('src', bestFromSrcset(source.getAttribute('srcset') || source.getAttribute('data-srcset')));
    }
  }
  // <noscript><img></noscript> fallbacks used by many lazy loaders
  for (const ns of doc.querySelectorAll('noscript')) {
    if (/<img/i.test(ns.textContent)) {
      const tmp = doc.createElement('div');
      tmp.innerHTML = ns.textContent;
      ns.replaceWith(...tmp.childNodes);
    }
  }
}

// Runs in worker threads (see extract-pool.js), so no database here: images an
// article uses are collected in `found` and the main thread registers them.
let found = [];

/** The proxy path the client will use for an absolute image URL (recorded in `found`). */
function imageRef(absUrl) {
  if (!absUrl || !/^https?:\/\//i.test(absUrl)) return null;
  const h = hash(absUrl);
  found.push([h, absUrl]);
  return `img/${h}`;
}

const textLen = (el) => el.textContent.replace(/\s+/g, ' ').trim().length;

/**
 * Remove "related articles" / promo blocks: containers whose content is almost
 * all links (or images wrapped in links) with very little prose of their own.
 */
function dropLinkFarms(root) {
  const blocks = [...root.querySelectorAll('article, section, aside, nav, ul, ol, div, figure, p')].reverse();
  for (const el of blocks) {
    if (!el.isConnected) continue;
    const links = el.querySelectorAll('a[href]');
    if (!links.length) continue;
    let linkText = 0;
    for (const a of links) linkText += textLen(a);
    const total = textLen(el);
    const prose = total - linkText;
    const linkedImgs = el.querySelectorAll('a img').length;
    const card = el.tagName === 'ARTICLE' && prose < 40;
    const farm = links.length >= 3 && prose < 200 && (linkText / Math.max(total, 1) > 0.5 || linkedImgs >= 2);
    if (card || farm) el.remove();
  }
}

// Short blocks that are site furniture, not article text. Compared without
// accents and case, so "Διαφήμιση" and "ΔΙΑΦΗΜΙΣΗ" both match.
const fold = (t) => t.normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim().toUpperCase();
const BOILERPLATE = [
  /^(ΔΙΑΦΗΜΙΣΗ|ADVERTISEMENT|ADVERTISING|SPONSORED)$/,
  /^ΔΙΑΒΑΣΤΕ (ΑΚΟΜΑ|ΕΠΙΣΗΣ|ΠΕΡΙΣΣΟΤΕΡΑ)\b/,
  /^(ΑΚΟΛΟΥΘ(Η|Ε)ΙΣΤΕ|FOLLOW)\b.*GOOGLE NEWS/,
  /^ADS?$/, // ad slots
  /ΕΓΓΡΑΦ\S* ΣΤΟ NEWSLETTER|^ΓΙΑ ΝΑ ΛΑΜΒΑΝΕΤΕ .*(EMAIL|NEWSLETTER)/, // sign-up box
];

function dropBoilerplate(root) {
  for (const el of [...root.querySelectorAll('p, div, span, li, h2, h3, h4, h5, h6, strong')].reverse()) {
    if (!el.isConnected || textLen(el) > 220) continue;
    const t = fold(el.textContent);
    const promo = el.querySelector('a[href*="news.google.com/publications"], a[href*="google.com/preferences/source"]');
    if (promo || BOILERPLATE.some((re) => re.test(t))) el.remove();
  }
}

/**
 * "Related stories" at the end, one per paragraph: trailing
 * paragraphs that are nothing but a link to another page of the same site.
 */
function dropTrailingRelated(root, baseUrl) {
  const host = new URL(baseUrl).hostname.replace(/^www\./, '');
  for (let el = lastLeaf(root); el; el = lastLeaf(root)) {
    const p = el.closest('p') || el;
    const a = p.tagName === 'P' && p.querySelectorAll('a[href]').length === 1 ? p.querySelector('a[href]') : null;
    if (!a || textLen(a) < textLen(p) - 2 || p.querySelector('img')) break;
    let h; try { h = new URL(a.href).hostname.replace(/^www\./, ''); } catch { break; }
    if (h !== host) break;
    p.remove();
  }
}

function lastLeaf(root) {
  // Descend through wrappers to the last element, stopping at headings and at
  // elements that end with their own text.
  let el = root.lastElementChild;
  while (el && !/^H[1-6]$/.test(el.tagName) && el.lastElementChild && !el.lastElementChild.nextSibling?.textContent.trim()) {
    el = el.lastElementChild;
  }
  return el;
}

// Letters and digits only: a repeat may differ in quotes, dots, accents or links.
const words = (t) => ` ${t.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toUpperCase()} `;
const REPEAT_MIN = 40; // shorter ones are left

/**
 * Text the page shows twice: the introduction under the title, or a pull quote, that is
 * also in the text itself. Only a whole one goes, when every sentence of it is there too.
 * Repeats inside the text stay: a summary quotes the statement that follows, a song has a
 * refrain, pictures share a credit.
 */
function dropRepeats(root) {
  const leaves = [...root.querySelectorAll('p, li, h2, h3, h4, h5, h6, td')].filter((el) => !el.querySelector('p, li'));
  const quotes = [...root.querySelectorAll('blockquote, aside')].filter((el) => !el.parentElement.closest('blockquote, aside'));
  const intro = leaves.filter((el) => el.tagName === 'P' && el.closest('header'));
  const body = leaves.filter((el) => !el.closest('header, blockquote, aside'));
  const text = body.map((el) => words(el.textContent)).join('\n');
  for (const el of [...intro, ...quotes]) {
    if (el.querySelector('img') || words(el.textContent).length < REPEAT_MIN) continue;
    const said = el.textContent.split(/(?<=[.!?;·…»])\s+|\n+/).map(words).filter((x) => x.trim());
    if (said.every((x) => text.includes(x.trimEnd()))) el.remove();
  }
}

function rewriteContent(html, baseUrl, titles) {
  const clean = DOMPurify.sanitize(html, {
    FORBID_TAGS: ['style', 'dialog', 'form', 'input', 'button', 'iframe', 'object', 'embed', 'video', 'audio', 'source', 'svg'],
    FORBID_ATTR: ['style', 'class', 'id', 'srcset', 'sizes', 'width', 'height', 'loading'],
    ALLOW_DATA_ATTR: false,
    WHOLE_DOCUMENT: false,
  });
  const frag = new JSDOM(`<body>${clean}</body>`, { url: baseUrl, virtualConsole: quiet }).window.document;
  for (const img of frag.querySelectorAll('img')) {
    // An empty src resolves to the page itself (some galleries do this).
    const raw = (img.getAttribute('src') || '').trim();
    if (!raw || img.src === baseUrl || isThemeImage(img.src)) { img.remove(); continue; }
    const p = imageRef(img.src);
    if (p) { img.setAttribute('src', p); img.setAttribute('loading', 'lazy'); }
    else img.remove();
  }
  for (const a of frag.querySelectorAll('a[href]')) {
    a.setAttribute('href', a.href); // absolute
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  }
  dropLinkFarms(frag.body);
  dropBoilerplate(frag.body);
  dropTrailingRelated(frag.body, baseUrl);
  // The reader shows the title itself; drop headings that repeat it.
  for (const h of frag.querySelectorAll('h1, h2')) {
    if (titles.some((t) => t && words(t) === words(h.textContent))) h.remove();
  }
  dropRepeats(frag.body);
  // Drop empty wrappers left after stripping media.
  for (const el of [...frag.querySelectorAll('figure, p, div, span, section')].reverse()) {
    if (!el.textContent.trim() && !el.querySelector('img')) el.remove();
  }
  // Headings left dangling at the end ("Related", "Read also") once their
  // link lists are gone.
  for (let last = lastLeaf(frag.body); last && /^H[1-6]$/.test(last.tagName); last = lastLeaf(frag.body)) {
    let parent = last.parentElement;
    last.remove();
    while (parent && parent !== frag.body && !textLen(parent) && !parent.querySelector('img')) {
      const up = parent.parentElement;
      parent.remove();
      parent = up;
    }
  }
  // Unwrap pointless nested <div>/<span> and collapse whitespace between tags.
  for (const el of frag.querySelectorAll('div, span')) {
    if (!el.attributes.length) el.replaceWith(...el.childNodes);
  }
  return frag.body.innerHTML.replace(/>\s+</g, '> <').replace(/\s{2,}/g, ' ').trim();
}

/**
 * Turn a page's HTML into a clean article. Returns null if Readability can't
 * find an article (index pages, paywalls, video-only pages...).
 */
export function extractArticle(html, url, feedItem = {}, site = {}) {
  found = [];
  const dom = new JSDOM(html, { url, virtualConsole: quiet });
  const doc = dom.window.document;
  fixLazyImages(doc);

  // Some sites split the body into several blocks (with ads in between) and
  // Readability keeps only one. A per-site selector merges them first.
  if (site.contentSelector) {
    const parts = [...doc.querySelectorAll(site.contentSelector)];
    if (parts.length) {
      const h1 = doc.querySelector('h1');
      const article = doc.createElement('article');
      if (h1) article.append(h1.cloneNode(true));
      for (const p of parts) article.append(...p.cloneNode(true).childNodes);
      doc.body.replaceChildren(article);
    }
  }

  const ogImage = doc.querySelector('meta[property="og:image"], meta[name="twitter:image"]')?.getAttribute('content');
  const article = new Readability(doc, { charThreshold: 400, keepClasses: false }).parse();
  dom.window.close();
  if (!article || !article.content) return null;

  const content = rewriteContent(article.content, url, [article.title, feedItem.title]);
  const text = DOMPurify.sanitize(content, { ALLOWED_TAGS: [] });
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  if (wordCount < 60) return null;

  let lead = feedItem.image || ogImage;
  try { lead = lead ? new URL(lead, url).href : null; } catch { lead = null; }
  // The main picture is often in the text too, at another size: use that one,
  // so the reader (which skips a main picture the text already has) shows it once.
  const inText = lead && found.find(([, src]) => src !== lead && samePictureKey(src) === samePictureKey(lead));
  if (inText) lead = inText[1];

  return {
    title: (article.title || feedItem.title || '').trim(),
    byline: article.byline?.trim() || feedItem.creator || null,
    excerpt: (article.excerpt || feedItem.contentSnippet || '').trim().slice(0, 400) || null,
    content,
    image: imageRef(lead),
    lang: article.lang || null,
    wordCount,
    images: found, // [hash, url] pairs to register
  };
}
