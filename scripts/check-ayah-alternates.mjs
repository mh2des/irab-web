import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const site = 'https://irab.app';
const read = path => readFileSync('dist' + path + '/index.html', 'utf8');
const verses = readdirSync('dist/en/quran/abasa').filter(v => /^\d+$/.test(v));
assert.equal(verses.length, 42);
let pairs = 0;
for (const verse of verses) {
  const ar = '/quran/abasa/' + verse;
  const en = '/en' + ar;
  const arabic = read(ar);
  const english = read(en);
  const eligible = arabic.includes('rel="canonical" href="' + site + ar + '"')
    && !/<meta name="(?:googlebot|robots)"[^>]*noindex/.test(arabic);
  if (eligible) pairs++;
  assert.ok(english.includes('rel="canonical" href="' + site + en + '"'), en);
  assert.doesNotMatch(english, /<meta name="(?:googlebot|robots)"[^>]*noindex/);
  for (const [html, target] of [[arabic, en], [english, ar]]) {
    assert.ok(html.includes('<a href="' + target + '"'), 'Missing language switch to ' + target);
    const tags = [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)];
    assert.equal(tags.length, eligible ? 3 : 0, target);
    if (eligible) {
      assert.deepEqual(Object.fromEntries(tags.map(m => m.slice(1))), {
        ar: site + ar, en: site + en, 'x-default': site + ar,
      }, target);
    }
  }
}
console.log('Abasa:', pairs, 'reciprocal pairs,', verses.length - pairs, 'navigation only.');
