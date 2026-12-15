import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const trial = new Set(['inna-wa-akhawatuha', 'al-mubtada-wal-khabar', 'huruf-al-jarr']);
const controls = new Set(['kana-wa-akhawatuha', 'al-asma-al-mawsula', 'al-jumla-al-ismiyya']);
const root = 'dist/duroos';
for (const lesson of readdirSync(root, { withFileTypes: true })) {
  if (!lesson.isDirectory()) continue;
  const slug = lesson.name;
  const html = readFileSync(root + '/' + slug + '/index.html', 'utf8');
  const link = html.match(/<a class="ls-try-go" href="([^"]+)"/)?.[1];
  if (!trial.delete(slug)) {
    if (controls.delete(slug) || link) assert.equal(link, '/#demo', slug);
    continue;
  }
  assert.ok(html.includes('data-lesson-try="example"'), slug);
  const url = new URL(link, 'https://irab.app');
  assert.equal(url.origin + url.pathname + url.hash, 'https://irab.app/#demo', slug);
  assert.deepEqual([...url.searchParams.keys()], ['s'], slug);
  const sentence = url.searchParams.get('s');
  assert.ok(sentence.length <= 200 && sentence.trim().split(/\s+/).length >= 2, slug);
  assert.ok(html.includes('>' + sentence + '</span>'), slug + ' example differs from prefill');
  assert.ok(!html.includes('firebaseapp.com'), slug);
}
assert.equal(trial.size + controls.size, 0, 'Missing trial or control lessons');
console.log('Verified lesson examples and baseline links.');
