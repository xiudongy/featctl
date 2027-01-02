import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  BUDGET_GZIP_BYTES,
  COMMANDS,
  DEFAULT_FORGE,
  DOCS_URLS,
  FORGES,
  INSTALL_COMMAND,
  REPO_URL,
  REQUIREMENTS,
  RUNTIMES,
  VERSION,
  initCommand,
} from "../src/facts.js";
import {
  LANGS,
  X_DEFAULT_LOCALE,
  home,
  notFoundFile,
  ogImagePath,
  pageFile,
} from "../src/langs.js";
import { SITE_DIR, gzipSize, renderHeaders } from "./build.mjs";
import { auditAllLocales } from "./l10n.mjs";
import {
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  parsePngDimensions,
  renderRobots,
  resolveSiteConfig,
} from "./seo.mjs";

const ALLOWED_ASSET_NS_URLS = new Set(["http://www.w3.org/2000/svg"]);
const VERSION_RE = /(?<![\w.])v?(\d+\.\d+\.\d+)(?![\d.])/g;

function checkRepoSync(repoRoot, errors) {
  const pyprojectPath = path.join(repoRoot, "pyproject.toml");
  const initPyPath = path.join(repoRoot, "featctl", "__init__.py");
  const cliPyPath = path.join(repoRoot, "featctl", "cli.py");
  const configPyPath = path.join(repoRoot, "featctl", "config.py");

  const pyproject = fs.readFileSync(pyprojectPath, "utf8");
  const initPy = fs.readFileSync(initPyPath, "utf8");
  const cliPy = fs.readFileSync(cliPyPath, "utf8");
  const configPy = fs.readFileSync(configPyPath, "utf8");

  const pyVersion = pyproject.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  if (pyVersion !== VERSION) {
    errors.push(`pyproject.toml version (${pyVersion}) != facts.VERSION (${VERSION})`);
  }

  const initVersion = initPy.match(/^__version__\s*=\s*"([^"]+)"/m)?.[1];
  if (initVersion !== VERSION) {
    errors.push(`featctl/__init__.py __version__ (${initVersion}) != facts.VERSION (${VERSION})`);
  }

  const reqPython = pyproject.match(/^requires-python\s*=\s*">=([^"]+)"/m)?.[1];
  if (`${reqPython}+` !== REQUIREMENTS.python) {
    errors.push(
      `pyproject.toml requires-python (${reqPython}) != facts.REQUIREMENTS.python (${REQUIREMENTS.python})`
    );
  }

  if (REQUIREMENTS.runtimeDeps === 0 && !/^dependencies\s*=\s*\[\s*\]/m.test(pyproject)) {
    errors.push("pyproject.toml dependencies is not empty while facts.REQUIREMENTS.runtimeDeps is 0");
  }

  if (!pyproject.includes(`:: ${REQUIREMENTS.license} License`)) {
    errors.push(`pyproject.toml classifiers do not match facts.REQUIREMENTS.license (${REQUIREMENTS.license})`);
  }

  const repoUrlMatch = pyproject.match(/^Repository\s*=\s*"([^"]+)"/m)?.[1];
  if (repoUrlMatch !== REPO_URL) {
    errors.push(`pyproject.toml Repository (${repoUrlMatch}) != facts.REPO_URL (${REPO_URL})`);
  }

  const runtimeBlock = cliPy.match(/RUNTIME_SKILL_DIRS[^=]*=\s*\{([\s\S]*?)\}/)?.[1];
  if (!runtimeBlock) {
    errors.push("Unable to parse RUNTIME_SKILL_DIRS in featctl/cli.py");
  } else {
    const cliRuntimes = {};
    for (const m of runtimeBlock.matchAll(/["']([^"']+)["']\s*:\s*Path\(\s*["']([^"']+)["']\s*\)/g)) {
      cliRuntimes[m[1]] = m[2];
    }
    const factRuntimes = Object.fromEntries(RUNTIMES.map((rt) => [rt.id, rt.skillDir]));
    const cliKeys = Object.keys(cliRuntimes).sort();
    const factKeys = Object.keys(factRuntimes).sort();
    if (JSON.stringify(cliKeys) !== JSON.stringify(factKeys)) {
      errors.push(`CLI runtimes (${cliKeys.join(",")}) != facts.RUNTIMES (${factKeys.join(",")})`);
    }
    for (const key of factKeys) {
      if (cliRuntimes[key] !== factRuntimes[key]) {
        errors.push(`Skill dir mismatch for ${key}: cli=${cliRuntimes[key]} vs facts=${factRuntimes[key]}`);
      }
    }
  }

  const cliCommands = [...cliPy.matchAll(/\bsub\.add_parser\(\s*["']([^"']+)["']/g)].map((m) => m[1]);
  if (JSON.stringify(cliCommands) !== JSON.stringify([...COMMANDS])) {
    errors.push(`CLI subcommands (${cliCommands.join(",")}) != facts.COMMANDS (${COMMANDS.join(",")})`);
  }

  const forgeMatch = cliPy.match(/p_init\.add_argument\(\s*["']--forge["'][^)]*choices=\[([^\]]+)\]/);
  const cliForges = forgeMatch
    ? [...forgeMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1])
    : [];
  if (JSON.stringify(cliForges) !== JSON.stringify([...FORGES])) {
    errors.push(`CLI init --forge choices (${cliForges.join(",")}) != facts.FORGES (${FORGES.join(",")})`);
  }

  const validForgesMatch = configPy.match(/VALID_FORGES\s*=\s*\{([^}]+)\}/);
  const configForges = validForgesMatch
    ? [...validForgesMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]).sort()
    : [];
  if (JSON.stringify(configForges) !== JSON.stringify([...FORGES].sort())) {
    errors.push(
      `config.VALID_FORGES (${configForges.join(",")}) != facts.FORGES (${[...FORGES].sort().join(",")})`
    );
  }

  if (!new RegExp(`auto_merge:\\s*str\\s*=\\s*"${REQUIREMENTS.autoMerge}"`).test(configPy)) {
    errors.push(`config.ForgeConfig.auto_merge does not default to "${REQUIREMENTS.autoMerge}"`);
  }

  const enforceExpected = REQUIREMENTS.checkerDefaultEnforce ? "True" : "False";
  const checkerBlock = configPy.match(/class CheckerConfig:[\s\S]*?(?=\n@dataclass|\nclass |$)/)?.[0] || "";
  if (!new RegExp(`enforce:\\s*bool\\s*=\\s*${enforceExpected}`).test(checkerBlock)) {
    errors.push(`config.CheckerConfig.enforce does not default to ${enforceExpected}`);
  }

  for (const [locale, url] of Object.entries(DOCS_URLS)) {
    const prefix = `${REPO_URL}/blob/main/`;
    if (!url.startsWith(prefix)) {
      errors.push(`DOCS_URLS.${locale} (${url}) does not start with ${prefix}`);
      continue;
    }
    const relDoc = url.slice(prefix.length);
    if (!fs.existsSync(path.join(repoRoot, relDoc))) {
      errors.push(`DOCS_URLS.${locale} target file missing at repo root: ${relDoc}`);
    }
  }
}

function parseAttributes(attrText) {
  const attrs = {};
  for (const m of attrText.matchAll(/\b([a-zA-Z0-9:-]+)="([^"]*)"/g)) {
    attrs[m[1].toLowerCase()] = m[2];
  }
  return attrs;
}

function collectTags(html, tagName) {
  const results = [];
  const re = new RegExp(`<${tagName}\\b([^>]*)>`, "gi");
  for (const m of html.matchAll(re)) {
    results.push(parseAttributes(m[1]));
  }
  return results;
}

function checkCommonHtmlIntegrity(html, lang, fileLabel, siteConfig, isNotFound, errors) {
  const langAttr = html.match(/<html\b[^>]*\blang="([^"]+)"/i)?.[1];
  if (langAttr !== lang.html) {
    errors.push(`${fileLabel}: <html lang="${langAttr}"> != "${lang.html}"`);
  }

  for (const m of html.matchAll(VERSION_RE)) {
    if (m[1] !== VERSION) {
      errors.push(`${fileLabel}: contains mismatched version "${m[0]}" (expected ${VERSION})`);
    }
  }

  const ids = new Set();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    const id = m[1];
    if (ids.has(id)) {
      errors.push(`${fileLabel}: duplicate id="${id}"`);
    }
    ids.add(id);
  }

  const symbols = new Set();
  for (const m of html.matchAll(/<symbol\b[^>]*\bid="([^"]+)"/g)) {
    symbols.add(m[1]);
  }
  for (const m of html.matchAll(/<use\b[^>]*\bhref="#([^"]+)"/g)) {
    if (!symbols.has(m[1])) {
      errors.push(`${fileLabel}: <use href="#${m[1]}"> references missing <symbol>`);
    }
  }

  for (const m of html.matchAll(/<a\b[^>]*\bhref="#([^"]+)"/g)) {
    if (!ids.has(m[1])) {
      errors.push(`${fileLabel}: internal anchor href="#${m[1]}" has no matching id`);
    }
  }

  for (const m of html.matchAll(/<([a-zA-Z0-9-]+)\b([^>]*)>/g)) {
    const tag = m[1].toLowerCase();
    const rawAttrs = m[2];
    const attrs = parseAttributes(rawAttrs);
    for (const attr of rawAttrs.matchAll(/\b([a-zA-Z0-9:-]+)="([^"]*https?:\/\/[^"]*)"/gi)) {
      const attrName = attr[1].toLowerCase();
      const url = attr[2];
      const allowedAnchor =
        tag === "a" && attrName === "href" && (url === REPO_URL || url.startsWith(`${REPO_URL}/`));
      const allowedHeadLink =
        !isNotFound &&
        tag === "link" &&
        attrName === "href" &&
        (attrs.rel === "canonical" || attrs.rel === "alternate") &&
        url.startsWith(`${siteConfig.origin}/`);
      const allowedHeadMeta =
        !isNotFound &&
        tag === "meta" &&
        attrName === "content" &&
        (attrs.property === "og:url" ||
          attrs.property === "og:image" ||
          attrs.name === "twitter:image") &&
        url.startsWith(`${siteConfig.origin}/`);

      if (!allowedAnchor && !allowedHeadLink && !allowedHeadMeta) {
        errors.push(`${fileLabel}: disallowed external URL on <${tag} ${attrName}="${url}">`);
      }
    }
  }

  for (const m of html.matchAll(/https?:\/\/[^\s"'<>)]+/gi)) {
    const url = m[0];
    const allowedRepo =
      url === REPO_URL || url.startsWith(`${REPO_URL}/`) || url === `${REPO_URL}.git`;
    const allowedOrigin =
      !isNotFound && (url === siteConfig.origin || url.startsWith(`${siteConfig.origin}/`));
    if (!allowedRepo && !allowedOrigin) {
      errors.push(`${fileLabel}: unexpected external URL "${url}"`);
    }
  }
}

function checkBuiltHtml(html, lang, fileLabel, siteConfig, errors) {
  checkCommonHtmlIntegrity(html, lang, fileLabel, siteConfig, false, errors);

  if (!html.includes(INSTALL_COMMAND)) {
    errors.push(`${fileLabel}: missing install command "${INSTALL_COMMAND}"`);
  }

  for (const rt of RUNTIMES) {
    const cmd = initCommand(rt.id, DEFAULT_FORGE);
    if (!html.includes(cmd)) {
      errors.push(`${fileLabel}: missing init command "${cmd}" in static HTML`);
    }
    if (!html.includes(rt.skillDir)) {
      errors.push(`${fileLabel}: missing skill dir "${rt.skillDir}" in static HTML`);
    }
  }

  const anchors = collectTags(html, "a");
  const langLinks = anchors.filter((a) => Object.hasOwn(a, "data-lang-link"));
  if (langLinks.length !== LANGS.length) {
    errors.push(`${fileLabel}: expected ${LANGS.length} language switcher links, found ${langLinks.length}`);
  }
  for (const entry of LANGS) {
    const link = langLinks.find((a) => a["data-lang-link"] === entry.code);
    if (!link) {
      errors.push(`${fileLabel}: missing language switcher link for "${entry.code}"`);
      continue;
    }
    if (link.href !== home(entry.code)) {
      errors.push(`${fileLabel}: language link "${entry.code}" href="${link.href}" != "${home(entry.code)}"`);
    }
    if (link.hreflang !== entry.html) {
      errors.push(`${fileLabel}: language link "${entry.code}" hreflang="${link.hreflang}" != "${entry.html}"`);
    }
    if (entry.code === lang.code && link["aria-current"] !== "page") {
      errors.push(`${fileLabel}: current language link "${entry.code}" missing aria-current="page"`);
    }
  }

  const links = collectTags(html, "link");
  const expectedCanonical = `${siteConfig.origin}${home(lang.code)}`;
  const canonicals = links.filter((l) => l.rel === "canonical");
  if (canonicals.length !== 1 || canonicals[0].href !== expectedCanonical) {
    errors.push(`${fileLabel}: canonical mismatch (expected single "${expectedCanonical}")`);
  }

  const alternates = links.filter((l) => l.rel === "alternate" && l.hreflang);
  for (const alt of LANGS) {
    const expectedHref = `${siteConfig.origin}${home(alt.code)}`;
    if (!alternates.some((l) => l.hreflang === alt.html && l.href === expectedHref)) {
      errors.push(`${fileLabel}: missing hreflang="${alt.html}" -> "${expectedHref}"`);
    }
  }
  const xDefaultHref = `${siteConfig.origin}${home(X_DEFAULT_LOCALE)}`;
  if (!alternates.some((l) => l.hreflang === "x-default" && l.href === xDefaultHref)) {
    errors.push(`${fileLabel}: missing hreflang="x-default" -> "${xDefaultHref}"`);
  }

  const metas = collectTags(html, "meta");
  const metaByProp = (prop) => metas.find((m) => m.property === prop)?.content;
  const metaByName = (name) => metas.find((m) => m.name === name)?.content;

  const expectedOgImage = `${siteConfig.origin}${ogImagePath(lang.code)}`;
  const expectedOgChecks = [
    ["og:type", "website"],
    ["og:site_name", "featctl"],
    ["og:url", expectedCanonical],
    ["og:locale", lang.ogLocale],
    ["og:image", expectedOgImage],
    ["og:image:type", "image/png"],
    ["og:image:width", String(OG_IMAGE_WIDTH)],
    ["og:image:height", String(OG_IMAGE_HEIGHT)],
  ];
  for (const [prop, expected] of expectedOgChecks) {
    const actual = metaByProp(prop);
    if (actual !== expected) {
      errors.push(`${fileLabel}: meta ${prop}="${actual}" != "${expected}"`);
    }
  }
  for (const prop of ["og:title", "og:description", "og:image:alt"]) {
    if (!metaByProp(prop)) {
      errors.push(`${fileLabel}: missing non-empty meta property="${prop}"`);
    }
  }

  if (metaByName("twitter:card") !== "summary_large_image") {
    errors.push(`${fileLabel}: twitter:card must be "summary_large_image"`);
  }
  if (metaByName("twitter:image") !== expectedOgImage) {
    errors.push(`${fileLabel}: twitter:image="${metaByName("twitter:image")}" != "${expectedOgImage}"`);
  }
  for (const name of ["twitter:title", "twitter:description", "twitter:image:alt"]) {
    if (!metaByName(name)) {
      errors.push(`${fileLabel}: missing non-empty meta name="${name}"`);
    }
  }

  const robotsMeta = metaByName("robots");
  if (siteConfig.preview) {
    if (robotsMeta !== "noindex, nofollow") {
      errors.push(`${fileLabel}: preview build must emit robots="noindex, nofollow"`);
    }
  } else if (robotsMeta !== undefined) {
    errors.push(`${fileLabel}: production landing page must not emit robots meta (found "${robotsMeta}")`);
  }

  if (!/<noscript>\s*<style>\.js-only\{display:none!important\}<\/style>\s*<\/noscript>/.test(html)) {
    errors.push(`${fileLabel}: missing <noscript> rule hiding .js-only controls`);
  }

  const appVer = html.match(/<script\s+type="module"\s+src="\/app\.js\?v=([^"]+)"/)?.[1];
  const demoPreloadVer = html.match(/<link\s+rel="modulepreload"\s+href="\/demo\.js\?v=([^"]+)"/)?.[1];
  if (!appVer || !demoPreloadVer || appVer !== demoPreloadVer) {
    errors.push(`${fileLabel}: modulepreload /demo.js?v= must match /app.js?v=`);
  }

  const previewSection = html.match(/<section\b[^>]*\bid="preview"[\s\S]*?<\/section>/i)?.[0];
  if (!previewSection) {
    errors.push(`${fileLabel}: missing #preview section`);
  } else {
    if (/<button\b/i.test(previewSection)) {
      errors.push(`${fileLabel}: #preview must not contain <button> elements in static HTML`);
    }
    const progressHtml =
      previewSection.match(/<ol\b[^>]*\bclass="[^"]*\bprogress\b[^"]*"[^>]*>([\s\S]*?)<\/ol>/i)?.[1] ||
      "";
    const progressItems = progressHtml.match(/<li\b[^>]*>/gi) || [];
    const litItems = progressHtml.match(/<li\b[^>]*\bclass="[^"]*\bon\b[^"]*"[^>]*>/gi) || [];
    if (progressItems.length !== 6 || litItems.length !== 1) {
      errors.push(
        `${fileLabel}: #preview .progress must have 6 <li> items with exactly 1 .on (found ${progressItems.length} items, ${litItems.length} lit)`
      );
    }
    if (!/<span\b[^>]*\bid="num"[^>]*>01 \/ 06<\/span>/.test(previewSection)) {
      errors.push(`${fileLabel}: #preview #num must display "01 / 06" in static HTML`);
    }
  }

  const demoCopyMatch = html.match(
    /<script\s+type="application\/json"\s+id="demo-copy">([\s\S]*?)<\/script>/
  );
  if (!demoCopyMatch) {
    errors.push(`${fileLabel}: missing <script type="application/json" id="demo-copy">`);
  } else {
    try {
      const parsed = JSON.parse(demoCopyMatch[1]);
      if (!parsed || typeof parsed !== "object" || !parsed.phases || !parsed.tasks) {
        errors.push(`${fileLabel}: #demo-copy JSON is missing phases or tasks`);
      }
    } catch (err) {
      errors.push(`${fileLabel}: #demo-copy contains invalid JSON (${err.message})`);
    }
  }
}

function checkNotFoundHtml(html, lang, fileLabel, siteConfig, errors) {
  checkCommonHtmlIntegrity(html, lang, fileLabel, siteConfig, true, errors);

  const metas = collectTags(html, "meta");
  const robotsMeta = metas.find((m) => m.name === "robots")?.content;
  if (robotsMeta !== "noindex, nofollow") {
    errors.push(`${fileLabel}: 404 page must emit robots="noindex, nofollow"`);
  }

  const links = collectTags(html, "link");
  if (links.some((l) => l.rel === "canonical")) {
    errors.push(`${fileLabel}: 404 page must not emit canonical link`);
  }
  if (links.some((l) => l.rel === "alternate" && l.hreflang)) {
    errors.push(`${fileLabel}: 404 page must not emit hreflang links`);
  }
  if (metas.some((m) => m.property?.startsWith("og:"))) {
    errors.push(`${fileLabel}: 404 page must not emit Open Graph meta tags`);
  }

  const anchors = collectTags(html, "a");
  if (anchors.some((a) => a["aria-current"] === "page") || /\baria-current\s*=\s*"page"/i.test(html)) {
    errors.push(`${fileLabel}: 404 page must not emit aria-current="page"`);
  }
  for (const entry of LANGS) {
    const expectedHref = home(entry.code);
    if (!anchors.some((a) => a.href === expectedHref)) {
      errors.push(`${fileLabel}: 404 page missing language home link "${expectedHref}"`);
    }
  }
}

function checkSitemapXml(distDir, siteConfig, errors) {
  const sitemapPath = path.join(distDir, "sitemap.xml");
  if (!fs.existsSync(sitemapPath)) {
    errors.push(`Missing sitemap.xml: ${sitemapPath}`);
    return;
  }

  const xml = fs.readFileSync(sitemapPath, "utf8");
  if (!xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')) {
    errors.push("sitemap.xml missing XML declaration");
  }

  const urlBlocks = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);
  if (urlBlocks.length !== LANGS.length) {
    errors.push(`sitemap.xml expected ${LANGS.length} <url> entries, found ${urlBlocks.length}`);
  }

  const locs = new Set(urlBlocks.map((block) => block.match(/<loc>([^<]+)<\/loc>/)?.[1]));
  for (const lang of LANGS) {
    const expectedLoc = `${siteConfig.origin}${home(lang.code)}`;
    if (!locs.has(expectedLoc)) {
      errors.push(`sitemap.xml missing <loc>${expectedLoc}</loc>`);
    }
  }

  for (const block of urlBlocks) {
    const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1] || "<unknown>";
    for (const alt of LANGS) {
      const expectedHref = `${siteConfig.origin}${home(alt.code)}`;
      const expectedTag = `rel="alternate" hreflang="${alt.html}" href="${expectedHref}"`;
      if (!block.includes(expectedTag)) {
        errors.push(`sitemap.xml ${loc} missing alternate ${alt.html}`);
      }
    }
    const xDefaultHref = `${siteConfig.origin}${home(X_DEFAULT_LOCALE)}`;
    if (!block.includes(`rel="alternate" hreflang="x-default" href="${xDefaultHref}"`)) {
      errors.push(`sitemap.xml ${loc} missing x-default alternate`);
    }
  }
}

function checkRobotsTxt(distDir, siteConfig, errors) {
  const robotsPath = path.join(distDir, "robots.txt");
  if (!fs.existsSync(robotsPath)) {
    errors.push(`Missing robots.txt: ${robotsPath}`);
    return;
  }
  const actual = fs.readFileSync(robotsPath, "utf8");
  const expected = renderRobots(siteConfig);
  if (actual !== expected) {
    errors.push(`robots.txt mismatch (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  }
}

function checkHeadersFile(distDir, siteConfig, errors) {
  const headersPath = path.join(distDir, "_headers");
  if (!fs.existsSync(headersPath)) {
    errors.push(`Missing _headers: ${headersPath}`);
    return;
  }

  const actual = fs.readFileSync(headersPath, "utf8");
  const expected = renderHeaders(siteConfig);

  if (!actual.includes("X-Content-Type-Options: nosniff")) {
    errors.push("_headers missing X-Content-Type-Options: nosniff");
  }
  if (!actual.includes("Referrer-Policy:")) {
    errors.push("_headers missing Referrer-Policy header");
  }
  if (!actual.includes("Content-Security-Policy:")) {
    errors.push("_headers missing Content-Security-Policy header");
  }
  if (!actual.includes("Permissions-Policy:")) {
    errors.push("_headers missing Permissions-Policy header");
  }

  checkAssetUrls(actual, "_headers", errors);

  if (siteConfig.preview) {
    if (!actual.includes("X-Robots-Tag: noindex, nofollow")) {
      errors.push("_headers preview build must include X-Robots-Tag: noindex, nofollow");
    }
  } else if (/noindex/i.test(actual)) {
    errors.push("_headers production build must not contain noindex");
  }

  if (actual !== expected) {
    errors.push("_headers mismatch (differs from renderHeaders output)");
  }
}

function checkOgImages(distDir, errors) {
  for (const lang of LANGS) {
    const rel = `og/${lang.code}.png`;
    const ogPath = path.join(distDir, rel);
    if (!fs.existsSync(ogPath)) {
      errors.push(`Missing OG image: ${ogPath}`);
      continue;
    }
    try {
      const dims = parsePngDimensions(fs.readFileSync(ogPath));
      if (dims.width !== OG_IMAGE_WIDTH || dims.height !== OG_IMAGE_HEIGHT) {
        errors.push(
          `${rel}: dimensions ${dims.width}x${dims.height} != ${OG_IMAGE_WIDTH}x${OG_IMAGE_HEIGHT}`
        );
      }
    } catch (err) {
      errors.push(`${rel}: ${err.message}`);
    }
  }
}

function checkAssetUrls(source, label, errors, { allowSvgNs = false } = {}) {
  for (const m of source.matchAll(/https?:\/\/[^\s"'<>)]+/gi)) {
    if (allowSvgNs && ALLOWED_ASSET_NS_URLS.has(m[0])) continue;
    errors.push(`${label} must not contain external http(s) URLs (found "${m[0]}")`);
  }
}

export function runChecks({
  distDir = path.join(SITE_DIR, "dist"),
  repoRoot = path.resolve(SITE_DIR, ".."),
  contentDir = path.join(SITE_DIR, "content"),
  budgetBytes = BUDGET_GZIP_BYTES,
  siteOrigin,
  siteEnv,
  preview,
} = {}) {
  const siteConfig = resolveSiteConfig({ siteOrigin, siteEnv, preview });
  const errors = [];

  checkRepoSync(repoRoot, errors);
  errors.push(...auditAllLocales(contentDir));

  const cssPath = path.join(distDir, "site.css");
  const demoPath = path.join(distDir, "demo.js");
  const jsPath = path.join(distDir, "app.js");

  if (!fs.existsSync(cssPath)) errors.push(`Missing built asset: ${cssPath}`);
  if (!fs.existsSync(demoPath)) errors.push(`Missing built asset: ${demoPath}`);
  if (!fs.existsSync(jsPath)) errors.push(`Missing built asset: ${jsPath}`);

  const budgets = {};

  if (fs.existsSync(cssPath) && fs.existsSync(demoPath) && fs.existsSync(jsPath)) {
    const css = fs.readFileSync(cssPath, "utf8");
    const demoJs = fs.readFileSync(demoPath, "utf8");
    const appJs = fs.readFileSync(jsPath, "utf8");

    checkAssetUrls(css, "site.css", errors);
    checkAssetUrls(demoJs, "demo.js", errors);
    checkAssetUrls(appJs, "app.js", errors, { allowSvgNs: true });

    const appDemoImportVer = appJs.match(/from\s+["']\.\/demo\.js\?v=([^"']+)["']/)?.[1];
    if (!appDemoImportVer) {
      errors.push("app.js must import versioned ./demo.js?v=<hash>");
    }

    const cssBytes = gzipSize(css);
    const demoBytes = gzipSize(demoJs);
    const appBytes = gzipSize(appJs);
    const jsBytes = appBytes + demoBytes;

    for (const lang of LANGS) {
      const rel = pageFile(lang.code);
      const htmlPath = path.join(distDir, rel);
      if (!fs.existsSync(htmlPath)) {
        errors.push(`Missing built page: ${htmlPath}`);
      } else {
        const html = fs.readFileSync(htmlPath, "utf8");
        checkBuiltHtml(html, lang, rel, siteConfig, errors);

        const pageAppVer = html.match(/<script\s+type="module"\s+src="\/app\.js\?v=([^"]+)"/)?.[1];
        if (appDemoImportVer && pageAppVer && appDemoImportVer !== pageAppVer) {
          errors.push(
            `${rel}: app.js ./demo.js?v=${appDemoImportVer} does not match page asset v=${pageAppVer}`
          );
        }

        const htmlBytes = gzipSize(html);
        const totalBytes = htmlBytes + cssBytes + jsBytes;
        budgets[lang.code] = {
          route: home(lang.code),
          htmlBytes,
          cssBytes,
          appBytes,
          demoBytes,
          jsBytes,
          totalBytes,
          budgetBytes,
        };

        if (totalBytes > budgetBytes) {
          errors.push(
            `${rel}: gzip-9 total ${totalBytes} B exceeds budget ${budgetBytes} B (HTML ${htmlBytes} + CSS ${cssBytes} + JS ${jsBytes})`
          );
        }
      }

      const rel404 = notFoundFile(lang.code);
      const path404 = path.join(distDir, rel404);
      if (!fs.existsSync(path404)) {
        errors.push(`Missing built 404 page: ${path404}`);
      } else {
        const html404 = fs.readFileSync(path404, "utf8");
        checkNotFoundHtml(html404, lang, rel404, siteConfig, errors);
      }
    }
  }

  checkOgImages(distDir, errors);
  checkSitemapXml(distDir, siteConfig, errors);
  checkRobotsTxt(distDir, siteConfig, errors);
  checkHeadersFile(distDir, siteConfig, errors);

  if (errors.length > 0) {
    throw new Error(`Site check failed with ${errors.length} issue(s):\n- ${errors.join("\n- ")}`);
  }

  return { ok: true, siteConfig, budgets };
}

function isMainModule() {
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isMainModule()) {
  const result = runChecks();
  console.log(
    `All featctl site checks passed (env=${result.siteConfig.siteEnv}, origin=${result.siteConfig.origin}):`
  );
  for (const lang of LANGS) {
    const b = result.budgets[lang.code];
    console.log(
      `  [${lang.code}] ${b.route} gzip-9: HTML ${b.htmlBytes} B + CSS ${b.cssBytes} B + JS ${b.jsBytes} B (app ${b.appBytes} B + demo ${b.demoBytes} B) = ${b.totalBytes} B / ${b.budgetBytes} B`
    );
  }
}
