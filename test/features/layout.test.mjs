import { feature, assert } from '../lib.mjs';

// Every page at three widths, light and dark, in both languages: nothing wider than the
// screen. The pictures in test-results/<browser>/ are for looking at.
const PAGES = [['home', '#/'], ['search', '#/search'], ['settings', '#/sites'], ['sources', '#/sources'], ['episodes', '#/show/talks'], ['whatsnew', '#/whatsnew'], ['article', null]];
for (const [width, colorScheme, locale] of [[320, 'light', 'el-GR'], [390, 'dark', 'en-GB'], [1100, 'light', 'el-GR']]) {
  feature(`layout: ${width} px, ${colorScheme}, ${locale}`, { sources: ['morning', 'evening', 'talks', 'clips'], viewport: { width, height: 800 }, colorScheme, locale }, async ({ page, go, articles, shot }) => {
    const wide = [];
    for (const [name, hash] of PAGES) {
      await go(hash || `#/a/${(await articles()).find((a) => a.site === 'evening').id}`);
      await page.waitForTimeout(300);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (over > 0) wide.push(`${name}: ${over} px`);
      let text = await page.locator('#view').innerText();
      if (name === 'whatsnew') text = text.replace(/"[^"\n]*"|«[^»\n]*»/g, ''); // a note may quote what was wrong
      assert.ok(text.trim().length > 30, `${name} is empty`);
      assert.doesNotMatch(text, /null|undefined|NaN|\[object/, `${name} shows a value that isn't there`);
      await shot(`${width}-${colorScheme}-${name}`);
    }
    assert.deepEqual(wide, []);
  });
}
