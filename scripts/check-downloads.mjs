import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Independent of stores.ts so an accidental listing change fails CI.
const apple = 'https://apps.apple.com/app/apple-store/id6765811277';
const play = 'https://play.google.com/store/apps/details?id=com.irabapp.arabic';
const appId = 'https://irab.app/#mobile-app';
const sitemap = readFileSync('dist/sitemap-pages.xml', 'utf8');

for (const prefix of ['', '/en']) {
  for (const route of ['', '/download', '/tool', '/press', '/about']) {
    const path = prefix + route;
    const html = readFileSync('dist' + path + '/index.html', 'utf8');
    const links = [...html.matchAll(/<a\b[^>]*\shref="(https:\/\/(?:apps\.apple\.com\/app\/|play\.google\.com\/store\/apps\/details)[^"]+)"/g)]
      .map(m => new URL(m[1].replace(/&amp;|&#38;/g, '&')));
    const platforms = new Set();
    for (const url of links) {
      if (url.hostname === 'apps.apple.com') {
        assert.equal(url.origin + url.pathname, apple, path);
        assert.ok(url.searchParams.get('ct'), path + ' missing Apple campaign');
      } else {
        assert.equal(url.searchParams.get('id'), 'com.irabapp.arabic', path);
      }
      platforms.add(url.hostname);
    }
    assert.equal(platforms.size, 2, path + ' needs both stores');
    if (route === '/about') {
      const nodes = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)]
        .map(m => JSON.parse(m[1]));
      const founder = nodes.find(n => n['@type'] === 'Person');
      const org = nodes.find(n => n['@type'] === 'Organization');
      assert.ok(founder?.sameAs?.length && org?.sameAs?.length, path);
      for (const url of org.sameAs) {
        assert.ok(!founder.sameAs.includes(url), path + ' shared identity ' + url);
        assert.ok(html.includes('href="' + url + '"'), path + ' missing publisher link');
      }
    }
    if (route !== '/download') continue;

    const canonical = 'https://irab.app' + path;
    assert.ok(sitemap.includes('<loc>' + canonical + '</loc>'), path + ' sitemap');
    assert.ok(html.includes('rel="canonical" href="' + canonical + '"'), path + ' canonical');
    for (const [lang, target] of [['ar', '/download'], ['en', '/en/download']]) {
      assert.ok(html.includes('hreflang="' + lang + '" href="https://irab.app' + target + '"'), path + ' ' + lang);
    }
    const nodes = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)]
      .map(m => JSON.parse(m[1]));
    const app = nodes.find(n => n['@type'] === 'MobileApplication');
    assert.equal(app?.['@id'], appId, path);
    assert.equal(nodes.find(n => n['@type'] === 'WebPage')?.mainEntity?.['@id'], appId, path);
    for (const key of ['sameAs', 'downloadUrl']) {
      assert.deepEqual(new Set(app[key]), new Set([apple, play]), path + ' ' + key);
    }
  }
}
console.log('Verified both official download pages and store links on 10 pages.');
