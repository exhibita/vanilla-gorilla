# 🦍 Vanilla Gorilla

Vanilla Gorilla is a minimalist, lightning-fast static site compiler built on pure **Vanilla HTML, CSS, and client-side JavaScript**. It handles the heavy technical lifting of compiling templates, markdown content, and styling so that you can focus on building beautiful sites and content.

The repository is pre-optimized for **agentic workflows**—it includes native `.agents` instructions and skills so your AI assistant can construct pages, write blog posts, and manage style guides on your command.

---
## The Vanilla Gorilla Toolkit

Vanilla Gorilla is a set of four tools. Only the template is necessary. The other three tools help you start a site, give it a design, and change its content.

| Tool | What it does | Use it when |
|---|---|---|
| [create-vanilla-gorilla](https://github.com/exhibita/create-vanilla-gorilla) | A command (`npx create-vanilla-gorilla SITENAME`) that makes a new site from this template. It asks for the site address, title, description and theme. | You start a new site. You use it one time for each site. |
| [vanilla-gorilla-themes](https://github.com/exhibita/vanilla-gorilla-themes) | Twelve ready-made designs for blogs and salons. | You do not want to make your own design. Select a theme when you create the site. |
| [vanilla-gorilla](https://github.com/exhibita/vanilla-gorilla) (this template) | The static site compiler, the page skeletons, the documents and the AI agent skills. | You make your own design, work with an AI agent, or upgrade an older site. |
| [Gorilla To Go](https://gorillatogo.app) | A phone app that adds and edits blog posts, pages, galleries, links pages and images on your site. | You want to change the content of your site without a computer, a terminal or an AI agent. |

A typical path:

1. Run `npx create-vanilla-gorilla SITENAME`. Select a theme, or keep the default design.
2. Push the site to a GitHub repository.
3. Set up a deploy workflow. See [Deploying your Website to Hosting](./docs/EASYSTART.md#deploying-your-website-to-hosting).
4. Change the site with an AI agent or an editor on your computer, or with Gorilla To Go on your phone.

Gorilla To Go changes content only. It does not change the design. It needs your site in a GitHub repository with a GitHub Actions deploy workflow. See [Managing your site from your phone](./docs/EASYSTART.md#managing-your-site-from-your-phone-with-gorilla-to-go).

### Template version

This is template version 4 (`"vanillaGorilla": { "templateVersion": 4 }` in `package.json`). The themes and Gorilla To Go read this number:

- The themes need version 3 or newer. The blog post pictures and badges in the themes need version 4.
- Gorilla To Go needs version 2 or newer. Links pages need version 3. Blog post pictures and badges need version 4.

To upgrade an older site, see [docs/UPGRADE-v4.md](docs/UPGRADE-v4.md) (blog post image and badge), [docs/UPGRADE-v3.md](docs/UPGRADE-v3.md) (links pages) and [docs/UPGRADE-v2.md](docs/UPGRADE-v2.md) (drafts and galleries).

## Demo Site
The official demo is located at <a href="https://vg.exhibita.com" target="_blank">https://vg.exhibita.com</a>.
Other sites include:
- <a href="https://exhibita.com" target="_blank">https://exhibita.com</a> - This is written on the pre-cursor to the Vanilla Gorilla framework and will eventually be moved over to a full implementation of the Vanilla Gorilla framework.
- <a href="https://breezy.camp" target="_blank">https://breezy.camp</a> - COMING SOON: A simple website built for my travelling companion Breezy using the framework.

## 🔥 Let's Fire This Up and get working now!

If you are looking for the easiest way to get started with Vanilla Gorilla Static Site Generator, please follow the steps outlined in the [Easy Start Guide](./docs/EASYSTART.md).

## ⚡ Quickstart Command Reference

### 0. Create your initial folder

If you already have your computer set up for web development, you will most likely already have Node.JS, Git, and GitHub CLI installed and configured. If so, all you will need to do is run the following command from the folder that will be the parent of your SITENAME folder/directory where your project will run.
`npx create-vanilla-gorilla SITENAME`

The command asks for your site's address (URL), title and description, and writes them to `config.json`. The RSS feed and the sitemap use these values. If you made your site another way, open `config.json` and set `siteUrl`, `siteTitle` and `siteDescription` before your first deploy. Do not put secrets in `config.json`. It is committed to your repository.

### 1. Install Dependencies
After running the above command, you'll be presented with your immediate next steps. 
![screenshot of the output from running npx create-vanilla-gorilla SITENAME](./src/images/create-vanilla-gorilla-screenshot.png)
- Obviously, you'll want to `cd SITENAME` to change into the working directory for your project.
- To install the development dependencies (`cheerio` for templates, `chokidar` for watching, `gray-matter` for frontmatter, and `marked` for markdown rendering) you will run `npm install`
- To generate the site you will run `npm run watch`. This command will build the site and automatically monitors your source files for changes and instantly recompiles or restarts your application whenever you save a file. This way the files in the /dist folder will always be current to your saved changes so you can preview file changes in near-realtime.

### 2. Compile the Site
Run a full build after making changes if you haven't kept `npm run watch` running. This cleans the `/dist` directory, minifies the stylesheets, compiles all source HTML and Markdown pages, builds sitemaps and RSS feeds, and writes them to `/dist`:
```bash
npm run build
```

### 3. Create a Prettified Page (Pretty URLs)
To maintain beautiful directory-style URLs (e.g. `/blog/my-post/` instead of `/blog/my-post.html`), Vanilla Gorilla compiles every slug target as `index.html` inside a subfolder named after the slug.

To scaffold a new page or blog post with appropriate relative path nesting:
- **Markdown page (recommended for articles)**:
  ```bash
  npm run create-md -- blog blog/my-new-post
  ```
- **HTML page (for custom layouts)**:
  ```bash
  npm run create-page -- page my-custom-page
  ```
- **Blog post image and badge**: add `image:` (a path from `src/` or a full URL) and `badge:` (a short label) to the front matter of a blog post. The blog index and the recent posts list then show them (see [docs/UPGRADE-v4.md](docs/UPGRADE-v4.md)):
  ```yaml
  image: ./images/blog/my-post.png   # optional
  badge: Hair Care                    # optional
  ```
- **Gallery**: create a Markdown page with the `gallery` skeleton, then add an `images:` list to its front matter (see [docs/UPGRADE-v2.md](docs/UPGRADE-v2.md#galleries)):
  ```bash
  npm run create-md -- gallery gallery/travel-photos
  ```
- **Links page**: create a Markdown page with the `links` skeleton. It is a minimal page of link buttons with no site header, nav or footer. It is not listed in the nav, the blog, the feed or the gallery index. It is not in `sitemap.xml` unless you set `sitemap: true`.
  ```bash
  npm run create-md -- links links
  ```
  The new page has two sample links. Add these keys to the front matter. The Markdown body shows above the buttons.
  ```yaml
  skeleton: links
  title: My Links               # the H1
  image: ./images/me.png        # optional; a path or a URL
  image_alt: A portrait         # optional
  sitemap: true                 # optional; the default is false, so the page is not in sitemap.xml
  css: |                        # optional; local CSS overrides for this page
    .links-page { --color-primary: #c98263; }
  links:
    - url: https://example.com  # a full URL with a protocol; relative URLs are skipped
      text: My Website
  ```
  Each link opens in a new tab. A link can use `http:`, `https:`, `mailto:`, `tel:` or `sms:`. The build skips an entry that has no `text`, a relative URL, or a URL with another protocol, and prints a warning. The sample page `src/links/index.md` is a draft. Remove its `draft: true` line to publish it.
- **Draft**: add `draft: true` to the front matter of a Markdown page. The build does not publish it.

---

## 📁 Directory Structure

```
├── .agents/                    # AI Agent workflow configurations and instructions
│   ├── skills/                 # Custom skills equiping AI agents to build pages/styles
│   └── agents.md               # Main instructions defining development team roles
├── .github/
│   └── workflows/
│       └── pages.yml           # GitHub Actions workflow for automatic Pages deployment
├── src/                        # Active Development Source Code
│   ├── css/                    # Custom styling stylesheets (style.css minifies to style.min.css)
│   ├── skeletons/              # Page layouts (blog, gallery) used during scaffolding
│   ├── templates/              # Reusable template components (header.html, footer.html)
│   ├── includes/               # Optional HTML fragments for SSI includes (not published)
│   ├── blog/                   # Blog articles and generated blog listing
│   ├── gallery/                # Image gallery with built-in Lightshow Lightbox
│   ├── links/                  # Sample links page (skeleton: links)
│   └── index.html              # Homepage template
├── dist/                       # Compiled static production-ready output (Git-ignored)
├── build.js                    # Compiler execution script
├── config.json                 # Site address, title and description (committed; no secrets)
├── minify.js                   # CSS compression script
├── create-page.js              # Page and article generator scaffolding tool
├── invalidate.js               # CDN cache purger for CloudFront invalidations
├── package.json                # Project script config and dependencies
└── README.md                   # This documentation file
```

---

## 🎨 Design and Layout Features

### Ready-Made Themes
If you do not want to make your own design, use a theme from [vanilla-gorilla-themes](https://github.com/exhibita/vanilla-gorilla-themes). The `previews` folder of that repository has a picture of the home page of each theme. A blog theme is for articles. A salon theme is for a small business and adds services, booking and shop pages.

| Theme | Type | Look |
|---|---|---|
| `broadsheet` | Blog | Newspaper editorial: column rules and one press-red accent |
| `margin` | Blog | A quiet essay column with the dates in the left margin |
| `night-shift` | Blog | A dark developer blog with a sidebar and prominent code |
| `field-notes` | Blog | A travel and nature journal with taped photographs |
| `zine` | Blog | Loud and photocopied: thick outlines and hard shadows |
| `atelier` | Blog | A high-contrast magazine with very large italics |
| `maison` | Salon | Monochrome luxury with a brass accent |
| `lived-in` | Salon | Boho sand and terracotta with arched photographs |
| `barber-blade` | Salon | A classic barbershop in bottle green, cream and brass |
| `bloom` | Salon | A friendly salon in pastel colors |
| `chroma` | Salon | A dark color-specialist studio with a bright gradient |
| `still` | Salon | Scandinavian calm: pale stone, sage and oak |

To use a theme, give its name when you create the site:
```bash
npx create-vanilla-gorilla SITENAME --theme maison
```
Without `--theme`, the command lists the themes and asks you to select one. Press Enter to keep the default design below.

*   A theme replaces the sample pages, templates, skeletons, stylesheet and pictures in `src/`. A theme never changes `build.js`.
*   The site name, text and pictures of a theme are demo values. Replace them before your first deploy.
*   The themes need template version 3 or newer. Their blog post pictures and badges need version 4.
*   Select a theme when you create the site. A theme deletes the sample folders in `src/` (`blog`, `gallery`, `links`, `templates`, `skeletons` and others), so do not install one on a site that already has your own pages.

### Harmonious Earthy Design (the default theme)
The stylesheet `src/css/style.css` provides a simple, light-background organic style built using CSS variables:
*   **Linen background** (`#f8f6f2`) for comfortable reading.
*   **Bark Charcoal** (`#2b2927`) for deep semantic text contrast.
*   **Sage Green** (`#596e57`), **Terracotta Clay** (`#c98263`), and **Ochre Gold** (`#cca05a`) accents.
*   Elegant pairing of `Outfit` (sans-serif) and `Playfair Display` (serif) typography.

### CSS-Only Lightshow Lightbox
The gallery skeleton (`src/skeletons/gallery-skeleton.html`) features a pure-CSS interactive Lightshow lightbox. List the images in the `images:` front matter of a gallery page, and `build.js` generates the grid and the lightbox. By targeting elements via the CSS `:target` selector, clicking an image triggers a modal overlay without using a single line of client-side JavaScript. This preserves lightning-fast load times.

### Building Your Own Theme
Want to replace the default look, or port an existing website into Vanilla Gorilla? See [docs/THEMING.md](docs/THEMING.md) for a full guide to the template/skeleton system and a step-by-step conversion walkthrough. We have included a SKILL called design-apply that you can reference directly or by inference to allow the agent(s) to accomplish this task for you.

---

## 🤖 AI Agent Workflow

If you are using an agentic IDE (like Antigravity IDE), the AI assistant is configured to understand your framework layout and rules automatically. You can command your agent to:
*   *“Using the /design-apply skill, can you assist me in applying a new design to my site?”*
*   *“Create a new blog post about vanilla coding.”*
*   *“Generate a new photography gallery page from the gallery skeleton.”*
*   *“Refactor the earthy styling to add a new button component.”*
*   *“Compile and commit the changes to the main branch.”*

## 📄 License

This project is licensed under the GNU Affero General Public License v3 (AGPLv3). See the [LICENSE](./LICENSE) file for more details.

## Got Crabs?

[![shell-pet badge for exhibita/vanilla-gorilla](https://shell-pet.vercel.app/api/pet/exhibita/vanilla-gorilla.svg?layout=square&theme=dark)](https://github.com/exhibita/vanilla-gorilla)
