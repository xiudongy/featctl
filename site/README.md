# featctl static site

Zero-dependency static website for `featctl` across 10 locales, built with Node built-in modules only.

## Layout

- `src/facts.js`: Frozen source-of-truth registry (`VERSION`, `REPO_URL`, `DOCS_URLS`, `RUNTIMES`, `COMMANDS`, `FORGES`, `REQUIREMENTS`, `BUDGET_GZIP_BYTES`) verified against `pyproject.toml`, `featctl/__init__.py`, `featctl/cli.py`, and `featctl/config.py`.
- `src/langs.js`: Frozen 10-locale registry (`zh`, `en`, `zh-hant`, `ja`, `ko`, `de`, `fr`, `es`, `pt`, `ru`), `x-default` (`en`), and route helpers for landing pages, `404.html`, and Open Graph cards.
- `src/head.js`: `<head>` renderer for canonical links, `hreflang` alternates, Open Graph and Twitter Card tags, inline SVG favicon, theme boot script, and `<noscript>` control hiding.
- `src/demo.js`: Pure 6-step interactive checklist reducer and handoff serializer.
- `src/template.js`: Static HTML5 renderer for landing pages and per-locale `404.html` pages.
- `src/site.css`: System-font stylesheet with light and dark color tokens, responsive grid rules, and `@media (hover: hover)` guards.
- `src/app.js`: Progressive enhancement for theme switching, runtime init command switching, clipboard copy with manual-selection fallback, language switching, and the 6-step demo.
- `content/*.json` and `l10n/brief.md`: Parity-checked copy for all 10 locales and localization rules.
- `public/og/*.png`: 1200x630 Open Graph PNG cards for all 10 locales.
- `scripts/build.mjs`: Builds `dist/` with SHA-256 asset versioning, 10 landing pages, 10 `404.html` pages, `sitemap.xml`, `robots.txt`, and Cloudflare `_headers`.
- `scripts/check.mjs`: Audits repository facts sync, locale parity, HTML integrity, 404 semantics, SEO metadata, `_headers`, `robots.txt`, `sitemap.xml`, OG PNG dimensions, external URL allowlists, and the `<= 80 KiB` per-locale `gzip -9` budget.
- `scripts/l10n.mjs`: Audits recursive key parity, script leaks, protected CLI tokens, and SEO metadata length caps.
- `scripts/seo.mjs`: Resolves `SITE_ENV`, `SITE_ORIGIN`, and `PREVIEW`, renders `sitemap.xml` and `robots.txt`, and regenerates `public/og/*.png` with headless Chrome.
- `scripts/release.mjs`: Guarded preview and production release and rollback script. Defaults to `--dry-run`.
- `wrangler.preview.jsonc` and `wrangler.jsonc`: Separate Cloudflare Workers Static Assets configs for preview and production.
- `test/`: `node:test` suites covering facts sync, static builds, the 6-step demo state machine and UI, real `featctl init` execution, 10-locale copy and SEO, and release guardrails.

## Local commands

Run these commands inside `site/`:

```bash
npm run build   # generate site/dist for production defaults
npm run check   # audit sync, parity, SEO, _headers, and <= 80 KiB gzip-9 budget
npm test        # run all node:test suites
npm run verify  # run build + check + test
```

Run release dry-runs without touching Cloudflare:

```bash
node scripts/release.mjs --target preview --dry-run
node scripts/release.mjs --target prod --dry-run
node scripts/release.mjs --target prod --rollback --version-id <PREVIOUS_VERSION_ID> --dry-run
```

## Cloudflare Workers release and rollback

Preview and production use independent static-asset Workers and stay isolated from `fixctl-site` (`fix.xiaoxiaodong.ai`).

- Preview Worker: `featctl-site-preview` in `wrangler.preview.jsonc`. Sets `workers_dev: true`, `preview_urls: false`, and declares zero custom domain routes. Preview builds emit `noindex, nofollow` in HTML `<meta name="robots">`, `X-Robots-Tag: noindex, nofollow` in `_headers`, and `Disallow: /` in `robots.txt`.
- Production Worker: `featctl-site` in `wrangler.jsonc`. Sets `workers_dev: false`, `preview_urls: false`, and binds only `{ "pattern": "feat.xiaoxiaodong.ai", "custom_domain": true }`. Production builds omit all `noindex` directives and publish `Allow: /` plus `Sitemap:` in `robots.txt`.
- Zero paid resources: Neither config declares `main`, KV, D1, R2, Durable Objects, Analytics Engine, queues, triggers, workflows, or other stateful or paid bindings.

Follow this sequence for a release:

1. Run `npm run verify` inside `site/` and confirm all checks and tests pass.
2. Record current Worker deployments, routes, and DNS records before deploying:
   ```bash
   npx wrangler deployments list --config wrangler.preview.jsonc
   npx wrangler deployments list --config wrangler.jsonc
   ```
3. Run a preview dry-run with your actual `workers.dev` preview origin:
   ```bash
   node scripts/release.mjs --target preview --origin https://<your-preview-host>.workers.dev --dry-run
   ```
4. Deploy preview first with `--execute`, then check HTTP 200 on all 10 routes, 404 handling on a missing path, and `X-Robots-Tag: noindex, nofollow` response headers.
5. Run the production dry-run:
   ```bash
   node scripts/release.mjs --target prod --dry-run
   ```
6. Deploy production with `node scripts/release.mjs --target prod --execute` only after preview verification passes.

Use one of these rollback paths if a deployment fails verification:

- Roll back to a recorded version ID:
  ```bash
  node scripts/release.mjs --target prod --rollback --version-id <PREVIOUS_VERSION_ID> --execute
  ```
- Roll back to the immediately preceding deployment:
  ```bash
  npx wrangler rollback --config wrangler.jsonc
  ```
- Undo a first-ever launch with no prior version: remove the `feat.xiaoxiaodong.ai` custom domain route or delete the `featctl-site` Worker in the Cloudflare dashboard.

## Post-launch checklist

Keep public website links out of the root README files, `pyproject.toml`, and GitHub repository settings until production verification passes. Confirm that `https://feat.xiaoxiaodong.ai/` and all 10 locale routes (`/`, `/en/`, `/zh-hant/`, `/ja/`, `/ko/`, `/de/`, `/fr/`, `/es/`, `/pt/`, `/ru/`), `/robots.txt`, `/sitemap.xml`, and `/og/*.png` return HTTP 200 with security headers and no `noindex` header or meta tag.

After production verification passes, apply these updates in a follow-up commit:

1. `README.md`: add the live site link to the top navigation line and replace the pre-launch bullet under `Docs & contributing`.
2. `README.zh-CN.md`: add the live site link to the top navigation line and replace the pre-launch bullet under `更多文档与贡献`.
3. `pyproject.toml`: change `[project.urls]` `Homepage` from `"https://github.com/xiudongy/featctl"` to `"https://feat.xiaoxiaodong.ai/"` while keeping `Repository` pointed at GitHub.
4. GitHub repository About settings: set the Website field to `https://feat.xiaoxiaodong.ai/`.
