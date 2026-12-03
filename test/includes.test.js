import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildSite } from './build-site.js';

// Files in src/includes/ are fragments for SSI includes. The build does not publish them.
const skeleton = `<!--#include file="templates/header.html" -->
<!--#include file="includes/banner.html" -->
<h1 class="entry-title"></h1>
<div class="entry-content"></div>
<!--#include file="templates/footer.html" -->
`;

let site;

before(() => {
    site = buildSite({
        'includes/banner.html': '<aside class="banner">Fragment text</aside>\n',
        'includes/banner.css': '.banner { color: green; }\n',
        'includes/notes.md': '---\ntitle: Notes\n---\nNot a page.\n',
        'skeletons/banner-skeleton.html': skeleton,
        'about/index.md': '---\ntitle: About\nskeleton: banner\n---\nAbout text.\n',
        'plain/index.html': '<!--#include file="templates/header.html" -->\n<!--#include file="includes/banner.html" -->\n<p>Plain</p>\n<!--#include file="templates/footer.html" -->\n',
        'guide/includes/index.md': '---\ntitle: Nested\n---\nA page in a folder named includes below the top level.\n'
    }, { config: { siteUrl: 'https://example.com', siteTitle: 'Example', siteDescription: 'Example site' } });
});

after(() => site.cleanup());

test('a skeleton and an HTML page include a file from includes/ without a warning', () => {
    assert.equal(site.status, 0, site.output);
    assert.doesNotMatch(site.output, /Warning: Include file not found/);
    assert.match(site.read('about/index.html'), /<aside class="banner">Fragment text<\/aside>/);
    assert.match(site.read('plain/index.html'), /<aside class="banner">Fragment text<\/aside>/);
});

test('the build does not compile or copy files in includes/', () => {
    assert.doesNotMatch(site.output, /(Compiling (HTML|Markdown)|Copied asset): includes[\\/]/);
    assert.equal(site.exists('includes/banner.html'), false);
    assert.equal(site.exists('includes/banner.css'), false);
    assert.equal(site.exists('includes/notes.html'), false);
    assert.equal(site.exists('includes'), false);
});

test('sitemap.xml does not list files in includes/', () => {
    const sitemap = site.read('sitemap.xml');
    assert.doesNotMatch(sitemap, /example\.com\/includes\//);
    assert.match(sitemap, /example\.com\/about\/</);
});

test('only the top-level includes/ folder is left out', () => {
    assert.equal(site.exists('guide/includes/index.html'), true);
    assert.match(site.read('sitemap.xml'), /example\.com\/guide\/includes\/</);
});
