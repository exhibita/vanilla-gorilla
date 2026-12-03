import fs from 'fs/promises';
import path from 'path';
import { existsSync } from 'fs';
import chokidar from 'chokidar';
import { exec } from 'child_process';
import { promisify } from 'util';
import * as cheerio from 'cheerio';
import { marked } from 'marked';
import matter from 'gray-matter';

const execPromise = promisify(exec);

const SRC_DIR = './src';
const DIST_DIR = './dist';

// Default configuration (overridden by config.json, then by env variables)
const DEFAULT_SITE_URL = 'https://exhibita.github.io/vanilla-gorilla';
const TEMPLATE_REPOSITORY = 'exhibita/vanilla-gorilla';
const config = {
    siteUrl: DEFAULT_SITE_URL,
    siteTitle: 'Vanilla Gorilla',
    siteDescription: 'Vanilla HTML/CSS/JS compiler with agentic superpowers.',
    rssItemLimit: 20,
    postsPerPage: 10
};

// Try loading local config.json if it exists
try {
    if (existsSync('./config.json')) {
        const localConfig = JSON.parse(await fs.readFile('./config.json', 'utf8'));
        Object.assign(config, localConfig);
    }
} catch (err) {
    console.warn('Warning: Failed to parse config.json, using defaults.', err.message);
}

// Environment variables win over config.json
if (process.env.SITE_URL) config.siteUrl = process.env.SITE_URL;
if (process.env.SITE_TITLE) config.siteTitle = process.env.SITE_TITLE;
if (process.env.SITE_DESCRIPTION) config.siteDescription = process.env.SITE_DESCRIPTION;

// A site deployed with the template's address gets a wrong RSS feed and sitemap
if (process.env.GITHUB_ACTIONS === 'true' && config.siteUrl === DEFAULT_SITE_URL && process.env.GITHUB_REPOSITORY !== TEMPLATE_REPOSITORY) {
    console.warn(`Warning: siteUrl is the template default (${DEFAULT_SITE_URL}). Set siteUrl, siteTitle and siteDescription in config.json, so the RSS feed and sitemap use this site's address.`);
}

const { siteUrl: SITE_URL, siteTitle: SITE_TITLE, siteDescription: SITE_DESCRIPTION, rssItemLimit: RSS_ITEM_LIMIT, postsPerPage: POSTS_PER_PAGE } = config;

// Registry of blog post metadata collected during compilation, keyed by slug.
const blogPosts = new Map();

// Registry of gallery metadata collected during compilation, keyed by slug.
const galleries = new Map();

// Folders in src/ that hold build input, not pages: templates, skeletons and include fragments.
// The build does not publish them. Only the top-level folder counts: src/blog/includes/ is published.
const UNPUBLISHED_DIRS = new Set(['templates', 'skeletons', 'includes']);

function isUnpublished(relativePath) {
    return UNPUBLISHED_DIRS.has(relativePath.split(/[\\/]/)[0]);
}

// Compiled pages (paths relative to dist, with "/") that the sitemap leaves out.
const sitemapExcluded = new Set();

function gallerySlugFor(relativePath) {
    const parts = relativePath.split(/[\\/]/);
    if (parts.length !== 3 || parts[0] !== 'gallery') return null;
    if (parts[2] !== 'index.html' && parts[2] !== 'index.md') return null;
    return parts[1];
}

// Clean and recreate dist directory
async function cleanDist() {
    console.log('Cleaning dist directory...');
    await fs.rm(DIST_DIR, { recursive: true, force: true });
    await fs.mkdir(DIST_DIR, { recursive: true });
    sitemapExcluded.clear();
}

// Helper to get directory nesting depth relative to SRC_DIR
function getDepth(filePath) {
    const relativePath = path.relative(SRC_DIR, filePath);
    const parts = relativePath.split(/[\\/]/);
    return parts.length - 1; // index.html is depth 0, blog/my-post/index.html is depth 2
}

// Adjust relative links across a full cheerio document based on depth.
function adjustDocumentLinks($, depth) {
    if (depth === 0) return;

    const prefix = '../'.repeat(depth);

    $('*').each((_, el) => {
        const attribs = el.attribs;
        if (!attribs) return;
        for (const attr of Object.keys(attribs)) {
            const val = attribs[attr];
            if (!val) continue;
            if (val.startsWith('./')) {
                $(el).attr(attr, val.replace(/^\.\//, prefix));
            } else if (attr === 'style') {
                $(el).attr(attr, val.replace(/url\((['"]?)\.\//g, `url($1${prefix}`));
            }
        }
    });

    $('style').each((_, el) => {
        let css = $(el).text();
        css = css.replace(/url\((['"]?)\.\//g, `url($1${prefix}`);
        $(el).text(css);
    });
}

// Expand SSI-style includes: <!--#include file="templates/header.html" -->
async function expandIncludes(content, filePath) {
    const relativePath = path.relative(SRC_DIR, filePath);
    const includeRegex = /<!--#include\s+(?:file|virtual)="(.+?)"\s*-->/g;

    let modifiedContent = content;
    const matches = [...content.matchAll(includeRegex)];

    for (const m of matches) {
        const fullDirective = m[0];
        const includeFile = m[1];

        // Try resolving relative to SRC_DIR or current file dir
        let resolvedPath = path.join(SRC_DIR, includeFile);
        if (!existsSync(resolvedPath)) {
            resolvedPath = path.join(path.dirname(filePath), includeFile);
        }

        if (existsSync(resolvedPath)) {
            let templateContent = await fs.readFile(resolvedPath, 'utf8');
            modifiedContent = modifiedContent.replace(fullDirective, templateContent);
        } else {
            console.warn(`Warning: Include file not found: ${includeFile} (referenced in ${relativePath})`);
        }
    }

    return modifiedContent;
}

// True if this src-relative path is a blog post page (blog/<slug>/index.*),
// excluding the blog index itself and the author pages.
function blogSlugFor(relativePath) {
    const parts = relativePath.split(/[\\/]/);
    if (parts.length !== 3 || parts[0] !== 'blog' || parts[1] === 'author') return null;
    if (parts[2] !== 'index.html' && parts[2] !== 'index.md') return null;
    return parts[1];
}

function formatDisplayDate(date) {
    return date.toLocaleDateString('en-US', {
        year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'
    });
}

// Normalize a frontmatter date (YAML Date object or string) to a Date, or null.
function parseFrontmatterDate(value) {
    if (value instanceof Date) return isNaN(value) ? null : value;
    if (typeof value === 'string') {
        const isoDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value;
        const d = new Date(isoDateOnly);
        return isNaN(d) ? null : d;
    }
    return null;
}

// Parse a Markdown file's front matter. Return null when the YAML is not valid, so one bad page
// cannot stop the whole build. quiet skips the warning (the metadata pre-pass reads files that compile warns about).
function readFrontmatter(raw, relativePath, { quiet = false } = {}) {
    try {
        return matter(raw);
    } catch (err) {
        // gray-matter caches a file before it parses it, so a later read would return empty data instead of failing.
        matter.clearCache();
        if (!quiet) {
            console.warn(`Warning: Skipping ${relativePath}: front matter is not valid YAML (${err.message.split('\n')[0]}).`);
        }
        return null;
    }
}

// A Markdown page with "draft: true" in its front matter is not published.
function isDraft(frontmatter) {
    return frontmatter.draft === true || String(frontmatter.draft).toLowerCase() === 'true';
}

// A Markdown page with "skeleton: links" is a links page. It is never listed.
function isLinksPage(frontmatter) {
    return frontmatter.skeleton === 'links';
}

function truncateText(text, max = 200) {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length <= max) return clean;
    return clean.slice(0, max).replace(/\s+\S*$/, '') + '...';
}

// Extract post metadata from compiled HTML blog post
function collectHtmlPostMetadata(slug, content) {
    const $ = cheerio.load(content);

    const title = $('h1.entry-title').first().text().trim()
        || $('title').text().replace(/\s*-\s*$/, '').trim()
        || slug;

    const dateStr = $('meta[property="article:published_time"]').attr('content')
        || $('time.entry-date').attr('datetime');
    let date = dateStr ? new Date(dateStr) : null;
    if (date && isNaN(date)) date = null;

    const description = $('meta[property="og:description"]').attr('content')
        || truncateText($('.entry-content p').first().text());

    if (!date) {
        console.warn(`Warning: No publish date found for blog post "${slug}"; it will sort last.`);
    }

    const image = ($('meta[property="og:image"]').attr('content') || '').trim();
    const badge = ($('meta[property="article:section"]').attr('content') || '').trim();

    blogPosts.set(slug, { slug, title, date, description, image, badge });
}

// Extract gallery metadata from compiled HTML gallery
function collectHtmlGalleryMetadata(slug, content) {
    const $ = cheerio.load(content);

    const title = $('h1.entry-title').first().text().trim()
        || $('h1.page-title').first().text().trim()
        || $('title').text().replace(/\s*-\s*$/, '').trim()
        || slug;

    const dateStr = $('meta[property="article:published_time"]').attr('content')
        || $('time.entry-date').attr('datetime');
    let date = dateStr ? new Date(dateStr) : null;
    if (date && isNaN(date)) date = null;

    const description = $('meta[name="description"]').attr('content')
        || $('meta[property="og:description"]').attr('content')
        || truncateText($('.page-header p').first().text() || $('p').first().text());

    const cover = $('img').first().attr('src') || '';

    galleries.set(slug, { slug, title, date, description, cover });
}

// Compile a single HTML file
async function compileHtmlFile(filePath) {
    const relativePath = path.relative(SRC_DIR, filePath);
    const destPath = path.join(DIST_DIR, relativePath);

    if (isUnpublished(relativePath)) return;

    console.log(`Compiling HTML: ${relativePath}`);

    const content = await fs.readFile(filePath, 'utf8');
    const depth = getDepth(filePath);

    let modifiedContent = await expandIncludes(content, filePath);

    if (depth > 0) {
        const $ = cheerio.load(modifiedContent);
        adjustDocumentLinks($, depth);
        modifiedContent = $.html();
    }

    const slug = blogSlugFor(relativePath);
    if (slug) {
        collectHtmlPostMetadata(slug, content);
    }

    const gallerySlug = gallerySlugFor(relativePath);
    if (gallerySlug) {
        collectHtmlGalleryMetadata(gallerySlug, modifiedContent);
    }

    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.writeFile(destPath, modifiedContent, 'utf8');
}

// Compile a markdown file into a full HTML page by merging it into a skeleton.
async function compileMarkdownFile(filePath) {
    const relativePath = path.relative(SRC_DIR, filePath);

    if (isUnpublished(relativePath)) return;

    const htmlRelativePath = relativePath.replace(/\.md$/, '.html');
    const destPath = path.join(DIST_DIR, htmlRelativePath);

    const siblingHtml = filePath.replace(/\.md$/, '.html');
    if (existsSync(siblingHtml)) {
        console.warn(`Warning: Skipping ${relativePath} because ${path.relative(SRC_DIR, siblingHtml)} exists and compiles to the same destination.`);
        return;
    }

    console.log(`Compiling Markdown: ${relativePath}`);

    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = readFrontmatter(raw, relativePath);
    if (!parsed) {
        blogPosts.delete(blogSlugFor(relativePath));
        galleries.delete(gallerySlugFor(relativePath));
        await fs.rm(destPath, { force: true });
        return;
    }
    const { data: frontmatter, content: markdownBody } = parsed;

    if (isDraft(frontmatter)) {
        console.log(`Skipping draft: ${relativePath}`);
        blogPosts.delete(blogSlugFor(relativePath));
        galleries.delete(gallerySlugFor(relativePath));
        await fs.rm(destPath, { force: true });
        return;
    }

    if (!frontmatter.title) {
        console.warn(`Warning: Skipping ${relativePath}: frontmatter is missing required "title" field.`);
        return;
    }

    const skeletonName = frontmatter.skeleton || 'blog';
    const skeletonPath = path.join(SRC_DIR, 'skeletons', `${skeletonName}-skeleton.html`);
    if (!existsSync(skeletonPath)) {
        console.warn(`Warning: Skipping ${relativePath}: skeleton "${skeletonName}" not found at ${skeletonPath}.`);
        return;
    }

    const bodyHtml = marked.parse(markdownBody);
    const date = parseFrontmatterDate(frontmatter.date);

    // A links page is never listed: it stays out of the blog and gallery registries, whatever its path.
    const linksPage = isLinksPage(frontmatter);
    // A links page is in sitemap.xml only when its front matter has "sitemap: true".
    const sitemapKey = htmlRelativePath.replace(/\\/g, '/');
    if (linksPage && !(frontmatter.sitemap === true || String(frontmatter.sitemap).toLowerCase() === 'true')) {
        sitemapExcluded.add(sitemapKey);
    } else {
        sitemapExcluded.delete(sitemapKey);
    }
    const slug = linksPage ? null : blogSlugFor(relativePath);
    const images = galleryImages(frontmatter, relativePath);

    const skeletonContent = await fs.readFile(skeletonPath, 'utf8');
    const $ = cheerio.load(skeletonContent);

    // Inject title, body, and dates
    $('title').text(`${frontmatter.title} - ${SITE_TITLE}`);
    $('.entry-title').text(frontmatter.title);
    if ($('#gallery').length) {
        if (!$('#gallery-lightboxes').length) {
            console.warn(`Warning: ${relativePath}: skeleton "${skeletonName}" has #gallery but no #gallery-lightboxes; the lightbox will not work. See docs/UPGRADE-v2.md.`);
        }
        renderGallery($, images);
    }
    if ($('#links').length) {
        renderLinks($, frontmatter, relativePath);
    }
    $('.entry-content').html(bodyHtml);

    const $time = $('time.entry-date');
    if (date && $time.length) {
        $time.attr('datetime', date.toISOString().slice(0, 10));
        $time.text(formatDisplayDate(date));
    } else if ($time.length) {
        $time.closest('.posted-on').remove();
    }

    if (!slug) {
        $('.entry-footer').remove();
    }

    if (frontmatter.description) {
        $('meta[name="description"]').remove();
        $('head').append(`<meta name="description" content="${frontmatter.description.replace(/"/g, '&quot;')}"/>\n`);
    }

    const depth = getDepth(filePath);
    const merged = $.html();
    let finalContent = await expandIncludes(merged, filePath);

    if (depth > 0) {
        const $final = cheerio.load(finalContent);
        adjustDocumentLinks($final, depth);
        finalContent = $final.html();
    }

    if (slug) {
        const description = frontmatter.description
            || truncateText(cheerio.load(bodyHtml)('p').first().text());
        blogPosts.set(slug, { slug, title: frontmatter.title, date, description, ...postCardFields(frontmatter) });
    }

    const gallerySlug = linksPage ? null : gallerySlugFor(relativePath);
    if (gallerySlug) {
        const description = frontmatter.description
            || truncateText(cheerio.load(bodyHtml)('p').first().text());
        const cover = frontmatter.cover || images[0]?.src || cheerio.load(bodyHtml)('img').first().attr('src') || '';
        galleries.set(gallerySlug, { slug: gallerySlug, title: frontmatter.title, date, description, cover });
    }

    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.writeFile(destPath, finalContent, 'utf8');
}

// Copy a static asset
async function copyAsset(filePath) {
    const relativePath = path.relative(SRC_DIR, filePath);
    const destPath = path.join(DIST_DIR, relativePath);

    if (isUnpublished(relativePath)) return;

    try {
        if (existsSync(filePath)) {
            const stat = await fs.stat(filePath);
            if (stat.isDirectory()) {
                await fs.mkdir(destPath, { recursive: true });
                return;
            }
        }
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.copyFile(filePath, destPath);
    console.log(`Copied asset: ${relativePath}`);
    } catch (err) {
        console.error(`Error copying asset ${relativePath}:`, err.message);
    }
}

// Get sorted list of blog posts
function sortedPosts() {
    return [...blogPosts.values()].sort((a, b) => {
        if (!a.date && !b.date) return a.title.localeCompare(b.title);
        if (!a.date) return 1;
        if (!b.date) return -1;
        return b.date - a.date;
    });
}

function escapeHtml(text) {
    return String(text)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function escapeXml(text) {
    return escapeHtml(text).replace(/'/g, '&apos;');
}

// Make a gallery image path start with "./" so adjustDocumentLinks can fix it for the page depth.
function relativeImagePath(imagePath) {
    if (/^(\.{0,2}\/|[a-z][a-z0-9+.-]*:)/i.test(imagePath)) return imagePath;
    return `./${imagePath}`;
}

// Read the optional "image:" and "badge:" front matter of a blog post.
// The blog index and the recent posts list show them. A post with neither builds the same as before.
function postCardFields(frontmatter) {
    const image = typeof frontmatter.image === 'string' && frontmatter.image.trim()
        ? relativeImagePath(frontmatter.image.trim())
        : '';
    const badge = frontmatter.badge == null ? '' : String(frontmatter.badge).trim();
    return { image, badge };
}

// Read the "images:" front matter list. Return the usable entries as { src, alt, caption }.
// quiet skips the warnings (the metadata pre-pass reads files that compile warns about).
function galleryImages(frontmatter, relativePath, { quiet = false } = {}) {
    const warn = message => { if (!quiet) console.warn(message); };

    // undefined: no images key. null: an empty "images:" key, for example a new gallery with no photos yet.
    if (frontmatter.images == null) return [];
    if (!Array.isArray(frontmatter.images)) {
        warn(`Warning: ${relativePath}: "images" must be a list; ignoring it.`);
        return [];
    }

    const images = [];
    frontmatter.images.forEach((image, i) => {
        if (!image || typeof image.path !== 'string' || !image.path.trim()) {
            warn(`Warning: ${relativePath}: images[${i}] has no "path"; skipping it.`);
            return;
        }
        images.push({
            src: relativeImagePath(image.path.trim()),
            alt: String(image.alt ?? image.caption ?? ''),
            caption: image.caption == null ? '' : String(image.caption)
        });
    });
    return images;
}

// Fill the gallery skeleton's #gallery grid and #gallery-lightboxes with CSS-only lightbox markup.
function renderGallery($, images) {
    const count = images.length;

    const items = images.map((image, i) => {
        const captionHtml = image.caption
            ? `\n            <div class="gallery-caption">${escapeHtml(image.caption)}</div>`
            : '';
        return `    <div class="gallery-item">
        <a href="#img${i + 1}">
            <img src="${escapeHtml(image.src)}" alt="${escapeHtml(image.alt)}">${captionHtml}
        </a>
    </div>`;
    }).join('\n');

    const lightboxes = images.map((image, i) => {
        const prev = ((i - 1 + count) % count) + 1;
        const next = ((i + 1) % count) + 1;
        const descHtml = image.caption
            ? `\n        <div class="lightbox-desc">${escapeHtml(image.caption)}</div>`
            : '';
        const navHtml = count > 1
            ? `\n        <a class="lightbox-nav lightbox-prev" href="#img${prev}">&lsaquo;</a>\n        <a class="lightbox-nav lightbox-next" href="#img${next}">&rsaquo;</a>`
            : '';
        return `<div class="lightbox-target" id="img${i + 1}">
    <div class="lightbox-content">
        <img src="${escapeHtml(image.src)}" alt="${escapeHtml(image.alt)}">${descHtml}
        <a class="lightbox-close" href="#gallery">&times;</a>${navHtml}
    </div>
</div>`;
    }).join('\n');

    $('#gallery').html(`\n${items}\n`);
    $('#gallery-lightboxes').html(`\n${lightboxes}\n`);
}

// The only link protocols a links page accepts.
const ALLOWED_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:', 'sms:']);

// Read the "links:" front matter list. Return the usable entries as { href, text }.
// An entry needs a "text" and a full URL with a protocol. A relative URL is not valid.
function linkItems(frontmatter, relativePath) {
    if (frontmatter.links == null) return [];
    if (!Array.isArray(frontmatter.links)) {
        console.warn(`Warning: ${relativePath}: "links" must be a list; ignoring it.`);
        return [];
    }

    const links = [];
    frontmatter.links.forEach((link, i) => {
        const href = typeof link?.url === 'string' ? link.url.trim() : '';
        const text = link?.text == null ? '' : String(link.text).trim();
        if (!href || !text) {
            console.warn(`Warning: ${relativePath}: links[${i}] needs both "url" and "text"; skipping it.`);
            return;
        }

        let protocol;
        try {
            protocol = new URL(href).protocol;
        } catch {
            console.warn(`Warning: ${relativePath}: links[${i}] url "${href}" is not a full URL with a protocol; skipping it.`);
            return;
        }
        if (!ALLOWED_LINK_PROTOCOLS.has(protocol)) {
            console.warn(`Warning: ${relativePath}: links[${i}] url uses the protocol "${protocol}", which is not allowed; skipping it.`);
            return;
        }
        links.push({ href, text });
    });
    return links;
}

// Fill the links skeleton: the link buttons, the optional image, and the optional local CSS overrides.
function renderLinks($, frontmatter, relativePath) {
    const buttons = linkItems(frontmatter, relativePath).map(link =>
        `    <a class="link-button" href="${escapeHtml(link.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.text)}</a>`
    ).join('\n');
    $('#links').html(`\n${buttons}\n`);

    const image = typeof frontmatter.image === 'string' ? frontmatter.image.trim() : '';
    if (frontmatter.image != null && !image) {
        console.warn(`Warning: ${relativePath}: "image" must be a non-empty path or URL; ignoring it.`);
    }
    if (image) {
        $('#links-image').attr('src', relativeImagePath(image)).attr('alt', String(frontmatter.image_alt ?? ''));
    } else {
        $('#links-image').remove();
    }

    if (frontmatter.css != null && typeof frontmatter.css !== 'string') {
        console.warn(`Warning: ${relativePath}: "css" must be a string of CSS; ignoring it.`);
    } else if (frontmatter.css?.trim()) {
        // "<\/style" cannot close the style element, so the CSS cannot break out of it.
        const css = frontmatter.css.replace(/<\/(style)/gi, '<\\/$1');
        $('head').append(`<style id="links-overrides">\n${css}\n</style>\n`);
    }
}

// Generate the blog index
async function generateBlogIndex() {
    const srcIndexPath = path.join(SRC_DIR, 'blog', 'index.html');
    if (existsSync(srcIndexPath)) {
        console.warn('Warning: src/blog/index.html exists; skipping generated blog index.');
        return;
    }

    const templatePath = path.join(SRC_DIR, 'templates', 'blog-index.html');
    if (!existsSync(templatePath)) {
        console.warn('Warning: src/templates/blog-index.html not found; skipping blog index generation.');
        return;
    }

    console.log('Generating blog index...');
    await fs.rm(path.join(DIST_DIR, 'blog', 'page'), { recursive: true, force: true });

    const posts = sortedPosts();
    const pageCount = Math.max(1, Math.ceil(posts.length / POSTS_PER_PAGE));
    const template = await fs.readFile(templatePath, 'utf8');

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
        const pagePosts = posts.slice((pageNum - 1) * POSTS_PER_PAGE, pageNum * POSTS_PER_PAGE);

        const isFirst = pageNum === 1;
        const destDirParts = isFirst ? ['blog'] : ['blog', 'page', String(pageNum)];
        const depth = destDirParts.length;
        const postHrefPrefix = isFirst ? '' : '../../';

        const entries = pagePosts.map(post => {
            const dateHtml = post.date
                ? `\n                            <div class="entry-meta">\n                                <span class="posted-on"><time class="entry-date published" datetime="${post.date.toISOString().slice(0, 10)}">${formatDisplayDate(post.date)}</time></span>\n                            </div>`
                : '';
            const summaryHtml = post.description
                ? `\n                        <div class="entry-summary">\n                            <p>${escapeHtml(post.description)}</p>\n                        </div>`
                : '';
            const postHref = `${postHrefPrefix}${encodeURI(post.slug)}/`;
            const thumbnailHtml = post.image
                ? `\n                        <a class="post-thumbnail" href="${postHref}" tabindex="-1" aria-hidden="true"><img src="${escapeHtml(post.image)}" alt="" loading="lazy"></a>`
                : '';
            const badgeHtml = post.badge
                ? `\n                            <span class="entry-badge">${escapeHtml(post.badge)}</span>`
                : '';
            return `                    <article class="post type-post status-publish format-standard hentry${post.image ? ' has-post-thumbnail' : ''}">${thumbnailHtml}
                        <header class="entry-header">${badgeHtml}
                            <h2 class="entry-title"><a href="${postHref}">${escapeHtml(post.title)}</a></h2>${dateHtml}
                        </header>${summaryHtml}
                    </article>`;
        }).join('\n');

        const $ = cheerio.load(template);
        if (!isFirst) {
            $('title').text(`Blog - Page ${pageNum} - ${SITE_TITLE}`);
        }
        $('#blog-post-list').html('\n' + entries + '\n');

        // Navigation links
        const olderHref = isFirst ? 'page/2/' : `../${pageNum + 1}/`;
        const newerHref = pageNum === 2 ? '../../' : `../${pageNum - 1}/`;
        const older = pageNum < pageCount
            ? `\n                            <div class="nav-previous"><a href="${olderHref}">Older posts</a></div>`
            : '';
        const newer = !isFirst
            ? `\n                            <div class="nav-next"><a href="${newerHref}">Newer posts</a></div>`
            : '';
        if (older || newer) {
            $('#blog-post-list').after(`
                    <nav class="navigation paging-navigation" role="navigation" style="overflow: hidden;">
                        <h2 class="screen-reader-text">Posts navigation</h2>
                        <div class="nav-links">${older}${newer}
                        </div>
                    </nav>`);
        }

        const virtualPath = path.join(SRC_DIR, ...destDirParts, 'index.html');
        let finalContent = await expandIncludes($.html(), virtualPath);

        if (depth > 0) {
            const $final = cheerio.load(finalContent);
            adjustDocumentLinks($final, depth);
            finalContent = $final.html();
        }

        const destPath = path.join(DIST_DIR, ...destDirParts, 'index.html');
        await fs.mkdir(path.dirname(destPath), { recursive: true });
        await fs.writeFile(destPath, finalContent, 'utf8');
    }

    console.log(`Blog index generated: ${posts.length} posts across ${pageCount} page(s).`);
}

// Generate dist/rss.xml
async function generateRssFeed() {
    console.log('Generating RSS feed...');
    const posts = sortedPosts().filter(p => p.date).slice(0, RSS_ITEM_LIMIT);

    const items = posts.map(post => {
        const url = `${SITE_URL}/blog/${encodeURI(post.slug)}/`;
        return `    <item>
      <title>${escapeXml(post.title)}</title>
      <link>${url}</link>
      <guid isPermaLink="true">${url}</guid>
      <pubDate>${post.date.toUTCString()}</pubDate>
      <description>${escapeXml(post.description || '')}</description>
    </item>`;
    }).join('\n');

    const lastBuildDate = posts.length ? posts[0].date.toUTCString() : new Date().toUTCString();

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(SITE_TITLE)}</title>
    <link>${SITE_URL}/</link>
    <description>${escapeXml(SITE_DESCRIPTION)}</description>
    <language>en-US</language>
    <lastBuildDate>${lastBuildDate}</lastBuildDate>
    <atom:link href="${SITE_URL}/rss.xml" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>
`;

    await fs.writeFile(path.join(DIST_DIR, 'rss.xml'), xml, 'utf8');
    console.log(`RSS feed generated with ${posts.length} items.`);
}

// Generates the recent-posts.html template fragment
async function generateRecentPostsInclude() {
    console.log('Generating Recent Posts include...');
    const posts = sortedPosts().slice(0, 5);
    
    const items = posts.map(post => {
        const postHref = `./blog/${encodeURI(post.slug)}/`;
        const titleHtml = `<a class="wp-block-latest-posts__post-title" href="${postHref}">${escapeHtml(post.title)}</a>`;
        // A post with no "image:" and no "badge:" keeps the title-only item.
        if (!post.image && !post.badge) {
            return `    <li>${titleHtml}</li>`;
        }
        const lines = [];
        if (post.image) {
            lines.push(`<a class="wp-block-latest-posts__featured-image" href="${postHref}" tabindex="-1" aria-hidden="true"><img src="${escapeHtml(post.image)}" alt="" loading="lazy"></a>`);
        }
        if (post.badge) {
            lines.push(`<span class="wp-block-latest-posts__badge">${escapeHtml(post.badge)}</span>`);
        }
        lines.push(titleHtml);
        if (post.date) {
            lines.push(`<time class="wp-block-latest-posts__post-date" datetime="${post.date.toISOString().slice(0, 10)}">${formatDisplayDate(post.date)}</time>`);
        }
        if (post.description) {
            lines.push(`<div class="wp-block-latest-posts__post-excerpt">${escapeHtml(post.description)}</div>`);
        }
        return `    <li${post.image ? ' class="has-post-thumbnail"' : ''}>\n${lines.map(line => `        ${line}`).join('\n')}\n    </li>`;
    }).join('\n');

    const content = `<!-- 
    AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
    This file is generated by build.js based on the latest blog posts.
    Any manual changes will be overwritten during the next build.
-->
<ul class="wp-block-latest-posts__list wp-block-latest-posts">
${items}
</ul>`;

    const includePath = path.join(SRC_DIR, 'templates', 'recent-posts.html');
    await fs.writeFile(includePath, content, 'utf8');
}

// Injects next/previous navigation into compiled blog post HTML files
async function injectPostNavigation() {
    console.log('Injecting post navigation...');
    const posts = sortedPosts();
    
    for (let i = 0; i < posts.length; i++) {
        const post = posts[i];
        const prev = posts[i + 1]; // Older
        const next = posts[i - 1]; // Newer
        
        const postPath = path.join(DIST_DIR, 'blog', post.slug, 'index.html');
        if (!existsSync(postPath)) continue;

        const content = await fs.readFile(postPath, 'utf8');
        const $ = cheerio.load(content);
        
        const olderHtml = prev 
            ? `<div class="nav-previous"><a href="../${encodeURI(prev.slug)}/" rel="prev"><span class="meta-nav">Older Post</span><br/>${escapeHtml(prev.title)}</a></div>` 
            : '';
        const newerHtml = next 
            ? `<div class="nav-next"><a href="../${encodeURI(next.slug)}/" rel="next"><span class="meta-nav">Newer Post</span><br/>${escapeHtml(next.title)}</a></div>` 
            : '';
            
        if (olderHtml || newerHtml) {
            const navHtml = `<div class="nav-links">${olderHtml}${newerHtml}</div>`;
            $('#post-nav-placeholder').html(navHtml);
        } else {
            $('#post-nav-placeholder').remove();
        }

        await fs.writeFile(postPath, $.html(), 'utf8');
    }
}

// Generates sitemap.xml
async function generateSitemap() {
    console.log('Generating sitemap.xml...');
    const pages = [];
    
    async function walk(dir) {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                await walk(fullPath);
            } else if (entry.name.endsWith('.html')) {
                let relPath = path.relative(DIST_DIR, fullPath).replace(/\\/g, '/');
                if (sitemapExcluded.has(relPath)) continue;
                if (relPath.endsWith('index.html')) {
                    relPath = relPath.slice(0, -10);
                }
                pages.push(relPath);
            }
        }
    }

    await walk(DIST_DIR);
    
    const urls = pages.map(page => {
        const loc = `${SITE_URL}/${page}`;
        return `  <url>\n    <loc>${loc}</loc>\n    <changefreq>weekly</changefreq>\n  </url>`;
    }).join('\n');

    const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>`;

    await fs.writeFile(path.join(DIST_DIR, 'sitemap.xml'), sitemap, 'utf8');
}

async function generateBlogArtifacts() {
    try {
        await generateBlogIndex();
        await generateRssFeed();
        await generateRecentPostsInclude();
        await injectPostNavigation();
    } catch (err) {
        console.error('Error generating blog index/RSS/Nav:', err);
    }
}

// Walk src to collect metadata
async function collectAllMetadata(dir = SRC_DIR) {
    if (!existsSync(dir)) return;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        const relativePath = path.relative(SRC_DIR, fullPath);
        if (entry.isDirectory()) {
            await collectAllMetadata(fullPath);
        } else if (entry.isFile()) {
            const slug = blogSlugFor(relativePath);
            const gallerySlug = gallerySlugFor(relativePath);
            if (!slug && !gallerySlug) continue;

            if (slug) {
                if (entry.name.endsWith('.html')) {
                    const content = await fs.readFile(fullPath, 'utf8');
                    collectHtmlPostMetadata(slug, content);
                } else if (entry.name.endsWith('.md')) {
                    const raw = await fs.readFile(fullPath, 'utf8');
                    const parsed = readFrontmatter(raw, relativePath, { quiet: true });
                    if (!parsed) continue;
                    const { data: frontmatter, content: markdownBody } = parsed;
                    if (frontmatter.title && !isDraft(frontmatter) && !isLinksPage(frontmatter)) {
                        const date = parseFrontmatterDate(frontmatter.date);
                        const description = frontmatter.description
                            || truncateText(cheerio.load(marked.parse(markdownBody))('p').first().text());
                        blogPosts.set(slug, { slug, title: frontmatter.title, date, description, ...postCardFields(frontmatter) });
                    }
                }
            } else if (gallerySlug) {
                if (entry.name.endsWith('.html')) {
                    const content = await fs.readFile(fullPath, 'utf8');
                    collectHtmlGalleryMetadata(gallerySlug, content);
                } else if (entry.name.endsWith('.md')) {
                    const raw = await fs.readFile(fullPath, 'utf8');
                    const parsed = readFrontmatter(raw, relativePath, { quiet: true });
                    if (!parsed) continue;
                    const { data: frontmatter, content: markdownBody } = parsed;
                    if (frontmatter.title && !isDraft(frontmatter) && !isLinksPage(frontmatter)) {
                        const date = parseFrontmatterDate(frontmatter.date);
                        const description = frontmatter.description
                            || truncateText(cheerio.load(marked.parse(markdownBody))('p').first().text());
                        const cover = frontmatter.cover
                            || galleryImages(frontmatter, relativePath, { quiet: true })[0]?.src
                            || cheerio.load(marked.parse(markdownBody))('img').first().attr('src') || '';
                        galleries.set(gallerySlug, { slug: gallerySlug, title: frontmatter.title, date, description, cover });
                    }
                }
            }
        }
    }
}

// Recursively compile everything
async function buildAll(dir = SRC_DIR) {
    if (!existsSync(dir)) return;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            await buildAll(fullPath);
        } else if (entry.isFile()) {
            if (entry.name.endsWith('.html')) {
                await compileHtmlFile(fullPath);
            } else if (entry.name.endsWith('.md')) {
                await compileMarkdownFile(fullPath);
            } else {
                await copyAsset(fullPath);
            }
        }
    }
}

// Main
async function main() {
    const args = process.argv.slice(2);
    const isWatch = args.includes('--watch');

    await cleanDist();
    console.log('Building site...');
    
    await collectAllMetadata();
    await generateRecentPostsInclude();
    await buildAll();
    await generateBlogArtifacts();
    await generateGalleryIndex();
    await generateSitemap();
    
    console.log('Build complete.');

    if (isWatch) {
        console.log('\nWatching for changes in src/...\n');
        const watcher = chokidar.watch(SRC_DIR, {
            ignored: [
                /(^|[\/\\])\../,
                /templates[\/\\]recent-posts\.html$/
            ],
            persistent: true,
            ignoreInitial: true
        });

        watcher.on('all', async (event, filePath) => {
            const relativePath = path.relative(SRC_DIR, filePath);
            const parts = relativePath.split(/[\\/]/);

            if (isUnpublished(relativePath)) {
                // Ignore the auto-generated recent posts include file to prevent an infinite loop
                if (parts[0] === 'templates' && parts[1] === 'recent-posts.html') {
                    return;
                }
                const itemType = { templates: 'Template', skeletons: 'Skeleton', includes: 'Include' }[parts[0]];
                console.log(`\n${itemType} changed (${relativePath}). Rebuilding all files...`);
                try {
                    await buildAll();
                    await generateBlogArtifacts();
                    console.log('Rebuild complete.');
                } catch (err) {
                    console.error('Rebuild failed:', err);
                }
                return;
            }

            const isBlogPost = blogSlugFor(relativePath) !== null;

            if (event === 'add' || event === 'change' || event === 'addDir') {
                try {
                    if (event === 'addDir') {
                        await copyAsset(filePath);
                        return;
                    }
                    if (filePath.endsWith('.html')) {
                        await compileHtmlFile(filePath);
                    } else if (filePath.endsWith('.md')) {
                        await compileMarkdownFile(filePath);
                    } else {
                        if (filePath.endsWith('style.css')) {
                            console.log('style.css changed. Running CSS minifier...');
                            try {
                                const { stdout, stderr } = await execPromise('node minify.js');
                                if (stdout) console.log(stdout.trim());
                                if (stderr) console.error(stderr.trim());
                            } catch (minifyErr) {
                                console.error('Failed to run CSS minifier during watch:', minifyErr);
                            }
                        }
                        await copyAsset(filePath);
                    }
                    if (isBlogPost) {
                        await generateBlogArtifacts();
                    }
                    const isGallery = gallerySlugFor(relativePath) !== null;
                    if (isGallery) {
                        await generateGalleryIndex();
                    }
                } catch (err) {
                    console.error(`Error processing file ${relativePath}:`, err);
                }
            } else if (event === 'unlink' || event === 'unlinkDir') {
                try {
                    if (event === 'unlinkDir') {
                        const destPath = path.join(DIST_DIR, relativePath);
                        if (existsSync(destPath)) {
                            await fs.rm(destPath, { recursive: true, force: true });
                            console.log(`Deleted directory: ${relativePath}`);
                        }
                        return;
                    }
                    if (filePath.endsWith('.html')) {
                        const siblingMd = filePath.replace(/\.html$/, '.md');
                        if (existsSync(siblingMd)) {
                            console.log(`HTML deleted (${relativePath}), but sibling ${path.relative(SRC_DIR, siblingMd)} exists. Recompiling markdown...`);
                            await compileMarkdownFile(siblingMd);
                            return;
                        }
                    } else if (filePath.endsWith('.md')) {
                        const siblingHtml = filePath.replace(/\.md$/, '.html');
                        if (existsSync(siblingHtml)) {
                            console.log(`Markdown deleted (${relativePath}), but sibling ${path.relative(SRC_DIR, siblingHtml)} exists. Recompiling HTML...`);
                            await compileHtmlFile(siblingHtml);
                            return;
                        }
                    }

                const destRelative = relativePath.endsWith('.md')
                    ? relativePath.replace(/\.md$/, '.html')
                    : relativePath;
                const destPath = path.join(DIST_DIR, destRelative);

                    if (existsSync(destPath)) {
                        await fs.unlink(destPath);
                        console.log(`Deleted: ${destRelative}`);
                    }
                    if (isBlogPost) {
                        blogPosts.delete(blogSlugFor(relativePath));
                        await generateBlogArtifacts();
                    }
                    const gallerySlug = gallerySlugFor(relativePath);
                    if (gallerySlug) {
                        galleries.delete(gallerySlug);
                        await generateGalleryIndex();
                    }
                } catch (err) {
                    console.error(`Error deleting file ${relativePath}:`, err);
                }
            }
        });
    }
}

// Generate the gallery index
async function generateGalleryIndex() {
    // With no galleries, keep a hand-built src/gallery/index.html; otherwise generate an empty index.
    if (galleries.size === 0 && existsSync(path.join(SRC_DIR, 'gallery', 'index.html'))) {
        return;
    }

    const templatePath = path.join(SRC_DIR, 'templates', 'gallery-index.html');
    if (!existsSync(templatePath)) {
        console.warn('Warning: src/templates/gallery-index.html not found; skipping gallery index generation.');
        return;
    }

    console.log('Generating gallery index...');
    await fs.rm(path.join(DIST_DIR, 'gallery', 'page'), { recursive: true, force: true });

    const sortedGalleries = [...galleries.values()].sort((a, b) => {
        if (!a.date && !b.date) return a.title.localeCompare(b.title);
        if (!a.date) return 1;
        if (!b.date) return -1;
        return b.date - a.date;
    });

    const pageCount = Math.max(1, Math.ceil(sortedGalleries.length / POSTS_PER_PAGE));
    const template = await fs.readFile(templatePath, 'utf8');

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
        const pageGalleries = sortedGalleries.slice((pageNum - 1) * POSTS_PER_PAGE, pageNum * POSTS_PER_PAGE);

        const isFirst = pageNum === 1;
        const destDirParts = isFirst ? ['gallery'] : ['gallery', 'page', String(pageNum)];
        const depth = destDirParts.length;
        const hrefPrefix = isFirst ? '' : '../../';

        const entries = pageGalleries.map(gallery => {
            const descriptionHtml = gallery.description
                ? `<p style="margin: 0.5rem 0 0; font-size: 0.8rem; opacity: 0.8; font-weight: normal;">${escapeHtml(gallery.description)}</p>`
                : '';
            const coverSrc = gallery.cover || './images/gallery/sage-horizon.png';
            return `        <div class="gallery-item">
            <a href="${hrefPrefix}${encodeURI(gallery.slug)}/">
                <img src="${escapeHtml(coverSrc)}" alt="${escapeHtml(gallery.title)}">
                <div class="gallery-caption">
                    <strong>${escapeHtml(gallery.title)}</strong>
                    ${descriptionHtml}
                </div>
            </a>
        </div>`;
        }).join('\n');

        const $ = cheerio.load(template);
        if (!isFirst) {
            $('title').text(`Gallery - Page ${pageNum} - ${SITE_TITLE}`);
        }
        $('#gallery-list').html('\n' + entries + '\n');

        // Navigation links (pagination)
        const olderHref = isFirst ? 'page/2/' : `../${pageNum + 1}/`;
        const newerHref = pageNum === 2 ? '../../' : `../${pageNum - 1}/`;
        const older = pageNum < pageCount
            ? `\n                            <div class="nav-previous"><a href="${olderHref}">Older galleries</a></div>`
            : '';
        const newer = !isFirst
            ? `\n                            <div class="nav-next"><a href="${newerHref}">Newer galleries</a></div>`
            : '';
        if (older || newer) {
            $('#gallery-list').after(`
                    <nav class="navigation paging-navigation" role="navigation" style="overflow: hidden; width: 100%; margin-top: 2rem;">
                        <h2 class="screen-reader-text">Gallery navigation</h2>
                        <div class="nav-links">${older}${newer}
                        </div>
                    </nav>`);
        }

        const virtualPath = path.join(SRC_DIR, ...destDirParts, 'index.html');
        let finalContent = await expandIncludes($.html(), virtualPath);

        if (depth > 0) {
            const $final = cheerio.load(finalContent);
            adjustDocumentLinks($final, depth);
            finalContent = $final.html();
        }

        const destPath = path.join(DIST_DIR, ...destDirParts, 'index.html');
        await fs.mkdir(path.dirname(destPath), { recursive: true });
        await fs.writeFile(destPath, finalContent, 'utf8');
    }

    console.log(`Gallery index generated: ${sortedGalleries.length} galleries across ${pageCount} page(s).`);
}

main().catch(err => {
    console.error('Fatal build error:', err);
    process.exit(1);
});
