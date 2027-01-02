# featctl Static Site (P1)

Zero-dependency bilingual (`zh-CN` at `/` and `en` at `/en/`) static site for `featctl`, built with Node built-in modules only.

## Layout

- `src/facts.js`: Frozen source-of-truth registry (`VERSION`, `REPO_URL`, `DOCS_URLS`, `RUNTIMES`, `COMMANDS`, `FORGES`, `REQUIREMENTS`, `BUDGET_GZIP_BYTES`) kept in sync with the Python repository.
- `src/langs.js`: Language registry (`zh`, `en`) and route helper (`/` and `/en/`).
- `content/zh.json`, `content/en.json`: Parity-checked locale copy with identical recursive keys.
- `src/template.js`: Static HTML5 document renderer (includes theme boot script, `<noscript>` fallback commands, and static P1 hero preview).
- `src/site.css`: System-font stylesheet with light/dark tokens and responsive grid layout.
- `src/app.js`: Locale-agnostic progressive enhancement for theme toggle, runtime command switcher, and clipboard copy with manual-selection fallback.
- `scripts/build.mjs`: Builds `dist/index.html`, `dist/en/index.html`, `dist/site.css`, and `dist/app.js` with SHA-256 asset versioning and prints per-locale `gzip -9` totals.
- `scripts/check.mjs`: Audits repository truth sync, content parity, HTML integrity, external URL constraints, no-JS completeness, zero dead preview buttons, and `<= 80 KiB` per-locale `gzip -9` budget.
- `test/`: `node:test` suites covering facts sync (`facts.test.mjs`), static build & checks (`build.test.mjs`), and real `featctl init` execution (`init-e2e.test.mjs`).

## Commands

Run inside `site/`:

```bash
npm run build   # generate site/dist
npm run check   # sync, parity, HTML, and <= 80 KiB gzip-9 budget audit
npm test        # unit, build, and real featctl init e2e tests
npm run verify  # build + check + test
```

## P1 Scope

- Included: bilingual static landing pages (`/` and `/en/`), system fonts only, zero third-party packages, real runtime init command switcher with no-JS fallback, and repo truth verification.
- Out of scope for P1: interactive 6-step checklist demo (P2), additional 8 languages (P3), and Cloudflare Workers/Wrangler/DNS deployment config (P4).
