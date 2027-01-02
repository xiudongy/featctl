import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { BUDGET_GZIP_BYTES } from "../src/facts.js";
import {
  DEFAULT_SITE_ORIGIN,
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  normalizeSiteOrigin,
} from "../src/head.js";
import {
  LANGS,
  X_DEFAULT_LOCALE,
  home,
  notFoundFile,
  ogImagePath,
  pageFile,
} from "../src/langs.js";
import { SITE_DIR, buildSite, renderHeaders } from "../scripts/build.mjs";
import { runChecks } from "../scripts/check.mjs";
import { parsePngDimensions, resolveSiteConfig } from "../scripts/seo.mjs";

const PREVIEW_ORIGIN = "https://preview.example.workers.dev";

let prodDir;
let prodBuild;
let previewDir;
let previewBuild;

function parseAttrs(raw) {
  const attrs = {};
  for (const m of raw.matchAll(/\b([a-zA-Z0-9:-]+)="([^"]*)"/g)) {
    attrs[m[1].toLowerCase()] = m[2];
  }
  return attrs;
}

function collectTags(html, tagName) {
  const out = [];
  const re = new RegExp(`<${tagName}\\b([^>]*)>`, "gi");
  for (const m of html.matchAll(re)) {
    out.push(parseAttrs(m[1]));
  }
  return out;
}

function findUnwrappedHoverRules(cssSource) {
  const unwrapped = [];
  let i = 0;
  const len = cssSource.length;
  let buffer = "";
  const blockStack = [];
  let hoverSelectorCount = 0;

  while (i < len) {
    const ch = cssSource[i];

    if (ch === "/" && cssSource[i + 1] === "*") {
      const end = cssSource.indexOf("*/", i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      buffer += ch;
      i += 1;
      while (i < len) {
        const cur = cssSource[i];
        buffer += cur;
        i += 1;
        if (cur === "\\" && i < len) {
          buffer += cssSource[i];
          i += 1;
          continue;
        }
        if (cur === quote) break;
      }
      continue;
    }

    if (ch === "{") {
      const prelude = buffer.trim();
      buffer = "";
      const isMedia = /^@media\b/i.test(prelude);
      const isHoverMedia = isMedia && /\(\s*hover\s*:\s*hover\s*\)/i.test(prelude);
      const isAtRule = prelude.startsWith("@");

      if (!isAtRule && /:hover\b/i.test(prelude)) {
        hoverSelectorCount += 1;
        const insideHoverMedia = blockStack.some((entry) => entry.isHoverMedia);
        if (!insideHoverMedia) {
          unwrapped.push(prelude);
        }
      }

      blockStack.push({ prelude, isMedia, isHoverMedia });
      i += 1;
      continue;
    }

    if (ch === "}") {
      buffer = "";
      blockStack.pop();
      i += 1;
      continue;
    }

    if (ch === ";") {
      buffer = "";
      i += 1;
      continue;
    }

    buffer += ch;
    i += 1;
  }

  return { hoverSelectorCount, unwrapped };
}

before(() => {
  prodDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-seo-prod-"));
  prodBuild = buildSite({ outDir: prodDir, siteEnv: "production" });

  previewDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-seo-preview-"));
  previewBuild = buildSite({
    outDir: previewDir,
    siteEnv: "preview",
    siteOrigin: PREVIEW_ORIGIN,
  });
});

after(() => {
  if (prodDir) fs.rmSync(prodDir, { recursive: true, force: true });
  if (previewDir) fs.rmSync(previewDir, { recursive: true, force: true });
});

test("production build passes runChecks and emits complete SEO, hreflang, OG, and Twitter metadata on all 10 locales", () => {
  const result = runChecks({ distDir: prodDir, siteEnv: "production" });
  assert.equal(result.ok, true);
  assert.equal(prodBuild.siteConfig.origin, DEFAULT_SITE_ORIGIN);
  assert.equal(prodBuild.siteConfig.preview, false);

  const titles = new Set();
  const descriptions = new Set();

  for (const lang of LANGS) {
    const html = fs.readFileSync(path.join(prodDir, pageFile(lang.code)), "utf8");
    const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
    assert.ok(title && title.length > 0, `${lang.code}: missing <title>`);
    titles.add(title);

    const metas = collectTags(html, "meta");
    const metaByName = (name) => metas.find((m) => m.name === name)?.content;
    const metaByProp = (prop) => metas.find((m) => m.property === prop)?.content;

    const desc = metaByName("description");
    assert.ok(desc && desc.length > 0, `${lang.code}: missing meta description`);
    descriptions.add(desc);

    assert.equal(
      metaByName("robots"),
      undefined,
      `${lang.code}: production landing page must not emit meta robots`
    );

    const links = collectTags(html, "link");
    const expectedCanonical = `${DEFAULT_SITE_ORIGIN}${home(lang.code)}`;
    const canonicals = links.filter((l) => l.rel === "canonical");
    assert.equal(canonicals.length, 1);
    assert.equal(canonicals[0].href, expectedCanonical);

    const alternates = links.filter((l) => l.rel === "alternate" && l.hreflang);
    assert.equal(alternates.length, LANGS.length + 1);
    for (const alt of LANGS) {
      assert.ok(
        alternates.some(
          (l) => l.hreflang === alt.html && l.href === `${DEFAULT_SITE_ORIGIN}${home(alt.code)}`
        ),
        `${lang.code}: missing hreflang=${alt.html}`
      );
    }
    assert.ok(
      alternates.some(
        (l) =>
          l.hreflang === "x-default" &&
          l.href === `${DEFAULT_SITE_ORIGIN}${home(X_DEFAULT_LOCALE)}`
      ),
      `${lang.code}: missing x-default hreflang`
    );

    const expectedOgImage = `${DEFAULT_SITE_ORIGIN}${ogImagePath(lang.code)}`;
    assert.equal(metaByProp("og:type"), "website");
    assert.equal(metaByProp("og:site_name"), "featctl");
    assert.equal(metaByProp("og:title"), title);
    assert.equal(metaByProp("og:description"), desc);
    assert.equal(metaByProp("og:url"), expectedCanonical);
    assert.equal(metaByProp("og:locale"), lang.ogLocale);
    assert.equal(metaByProp("og:image"), expectedOgImage);
    assert.equal(metaByProp("og:image:type"), "image/png");
    assert.equal(metaByProp("og:image:width"), String(OG_IMAGE_WIDTH));
    assert.equal(metaByProp("og:image:height"), String(OG_IMAGE_HEIGHT));
    assert.equal(metaByProp("og:image:alt"), title);

    assert.equal(metaByName("twitter:card"), "summary_large_image");
    assert.equal(metaByName("twitter:title"), title);
    assert.equal(metaByName("twitter:description"), desc);
    assert.equal(metaByName("twitter:image"), expectedOgImage);
    assert.equal(metaByName("twitter:image:alt"), title);
  }

  assert.equal(titles.size, LANGS.length, "All 10 locales must have unique <title> values");
  assert.equal(
    descriptions.size,
    LANGS.length,
    "All 10 locales must have unique meta description values"
  );
});

test("all 10 OG PNG assets exist in dist/og/ with genuine 1200x630 dimensions", () => {
  for (const lang of LANGS) {
    const pngPath = path.join(prodDir, "og", `${lang.code}.png`);
    assert.ok(fs.existsSync(pngPath), `Missing OG PNG: ${pngPath}`);
    const dims = parsePngDimensions(fs.readFileSync(pngPath));
    assert.deepEqual(dims, { width: 1200, height: 630 });
  }

  assert.throws(() => parsePngDimensions(Buffer.from("not a png")), /Invalid PNG/);
  assert.throws(() => parsePngDimensions(Buffer.alloc(10)), /too short/);
});

test("production sitemap.xml and robots.txt cover all 10 locales and x-default", () => {
  const sitemap = fs.readFileSync(path.join(prodDir, "sitemap.xml"), "utf8");
  assert.ok(sitemap.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));

  const urlBlocks = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);
  assert.equal(urlBlocks.length, LANGS.length);

  const locs = urlBlocks.map((block) => block.match(/<loc>([^<]+)<\/loc>/)?.[1]);
  assert.deepEqual(
    locs,
    LANGS.map((lang) => `${DEFAULT_SITE_ORIGIN}${home(lang.code)}`)
  );

  for (const block of urlBlocks) {
    const xhtmlLinks = [...block.matchAll(/<xhtml:link\b([^>]+)\/>/g)].map((m) => parseAttrs(m[1]));
    assert.equal(xhtmlLinks.length, LANGS.length + 1);
    for (const alt of LANGS) {
      assert.ok(
        xhtmlLinks.some(
          (l) =>
            l.rel === "alternate" &&
            l.hreflang === alt.html &&
            l.href === `${DEFAULT_SITE_ORIGIN}${home(alt.code)}`
        )
      );
    }
    assert.ok(
      xhtmlLinks.some(
        (l) =>
          l.rel === "alternate" &&
          l.hreflang === "x-default" &&
          l.href === `${DEFAULT_SITE_ORIGIN}${home(X_DEFAULT_LOCALE)}`
      )
    );
  }

  const robots = fs.readFileSync(path.join(prodDir, "robots.txt"), "utf8");
  assert.equal(
    robots,
    `User-agent: *\nAllow: /\n\nSitemap: ${DEFAULT_SITE_ORIGIN}/sitemap.xml\n`
  );
});

test("root 404.html and all 9 locale 404 pages are noindex, clean of canonical/OG/hreflang, link all 10 locales, and have valid IDs/anchors", () => {
  for (const lang of LANGS) {
    const rel = notFoundFile(lang.code);
    const html = fs.readFileSync(path.join(prodDir, rel), "utf8");

    const metas = collectTags(html, "meta");
    assert.equal(
      metas.find((m) => m.name === "robots")?.content,
      "noindex, nofollow",
      `${rel}: missing noindex, nofollow`
    );
    assert.equal(
      metas.some((m) => m.property?.startsWith("og:")),
      false,
      `${rel}: must not emit og:* tags`
    );

    const links = collectTags(html, "link");
    assert.equal(
      links.some((l) => l.rel === "canonical"),
      false,
      `${rel}: must not emit canonical`
    );
    assert.equal(
      links.some((l) => l.rel === "alternate" && l.hreflang),
      false,
      `${rel}: must not emit hreflang alternates`
    );

    const anchors = collectTags(html, "a");
    assert.equal(
      anchors.some((a) => a["aria-current"] === "page"),
      false,
      `${rel}: 404 page must not emit aria-current="page"`
    );
    assert.equal(
      /\baria-current\s*=\s*"page"/i.test(html),
      false,
      `${rel}: 404 page must contain zero aria-current="page" attributes`
    );
    for (const entry of LANGS) {
      assert.ok(
        anchors.some((a) => a.href === home(entry.code)),
        `${rel}: missing link to ${home(entry.code)}`
      );
    }

    const ids = new Set();
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
      assert.equal(ids.has(m[1]), false, `${rel}: duplicate id="${m[1]}"`);
      ids.add(m[1]);
    }
    for (const m of html.matchAll(/<a\b[^>]*\bhref="#([^"]+)"/g)) {
      assert.ok(ids.has(m[1]), `${rel}: broken anchor href="#${m[1]}"`);
    }
    const symbols = new Set([...html.matchAll(/<symbol\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]));
    for (const m of html.matchAll(/<use\b[^>]*\bhref="#([^"]+)"/g)) {
      assert.ok(symbols.has(m[1]), `${rel}: broken SVG symbol ref "#${m[1]}"`);
    }
  }
});

test("all 10 locales stay under 80 KiB gzip-9 budget and embed only their own locale #demo-copy", () => {
  const allCopies = Object.fromEntries(
    LANGS.map((lang) => [
      lang.code,
      JSON.parse(fs.readFileSync(path.join(SITE_DIR, "content", `${lang.code}.json`), "utf8")),
    ])
  );

  for (const lang of LANGS) {
    const budget = prodBuild.budgets[lang.code];
    assert.ok(budget.totalBytes > 0);
    assert.ok(
      budget.totalBytes <= BUDGET_GZIP_BYTES,
      `${lang.code} gzip-9 total ${budget.totalBytes} exceeds ${BUDGET_GZIP_BYTES}`
    );

    const html = fs.readFileSync(path.join(prodDir, pageFile(lang.code)), "utf8");
    const matches = [
      ...html.matchAll(/<script\s+type="application\/json"\s+id="demo-copy">([\s\S]*?)<\/script>/g),
    ];
    assert.equal(matches.length, 1, `${lang.code}: expected single #demo-copy script`);

    const embedded = JSON.parse(matches[0][1]);
    assert.deepEqual(embedded, allCopies[lang.code].preview);

    const rawScript = matches[0][1];
    for (const other of LANGS) {
      if (other.code === lang.code) continue;
      const otherListTitle = allCopies[other.code].preview.listTitle;
      if (otherListTitle !== allCopies[lang.code].preview.listTitle) {
        assert.equal(
          rawScript.includes(otherListTitle),
          false,
          `${lang.code} #demo-copy must not embed ${other.code} copy`
        );
      }
    }
  }
});

test("preview build with custom origin emits noindex, Disallow robots.txt, and catches prod/preview check mismatches", () => {
  const previewCheck = runChecks({
    distDir: previewDir,
    siteEnv: "preview",
    siteOrigin: PREVIEW_ORIGIN,
  });
  assert.equal(previewCheck.ok, true);
  assert.equal(previewBuild.siteConfig.preview, true);
  assert.equal(previewBuild.siteConfig.origin, PREVIEW_ORIGIN);

  for (const lang of LANGS) {
    const html = fs.readFileSync(path.join(previewDir, pageFile(lang.code)), "utf8");
    const metas = collectTags(html, "meta");
    const links = collectTags(html, "link");
    const metaByName = (name) => metas.find((m) => m.name === name)?.content;
    const metaByProp = (prop) => metas.find((m) => m.property === prop)?.content;

    assert.equal(metaByName("robots"), "noindex, nofollow");
    assert.equal(
      links.find((l) => l.rel === "canonical")?.href,
      `${PREVIEW_ORIGIN}${home(lang.code)}`
    );
    const alternates = links.filter((l) => l.rel === "alternate" && l.hreflang);
    assert.equal(alternates.length, LANGS.length + 1);
    for (const alt of alternates) {
      assert.ok(alt.href.startsWith(`${PREVIEW_ORIGIN}/`));
    }
    assert.equal(metaByProp("og:url"), `${PREVIEW_ORIGIN}${home(lang.code)}`);
    assert.equal(metaByProp("og:image"), `${PREVIEW_ORIGIN}${ogImagePath(lang.code)}`);
    assert.equal(metaByName("twitter:image"), `${PREVIEW_ORIGIN}${ogImagePath(lang.code)}`);
  }

  const robots = fs.readFileSync(path.join(previewDir, "robots.txt"), "utf8");
  assert.equal(robots, "User-agent: *\nDisallow: /\n");

  assert.throws(
    () => runChecks({ distDir: previewDir, siteEnv: "production", siteOrigin: PREVIEW_ORIGIN }),
    /production landing page must not emit robots meta/
  );
  assert.throws(
    () => runChecks({ distDir: prodDir, siteEnv: "preview", siteOrigin: DEFAULT_SITE_ORIGIN }),
    /preview build must emit robots="noindex, nofollow"/
  );

  const envPreviewDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-seo-env-preview-"));
  const prevPreview = process.env.PREVIEW;
  const prevOrigin = process.env.SITE_ORIGIN;
  const prevEnv = process.env.SITE_ENV;
  try {
    delete process.env.SITE_ENV;
    process.env.PREVIEW = "1";
    process.env.SITE_ORIGIN = PREVIEW_ORIGIN;

    const envBuilt = buildSite({ outDir: envPreviewDir });
    assert.equal(envBuilt.siteConfig.siteEnv, "preview");
    assert.equal(envBuilt.siteConfig.preview, true);
    assert.equal(envBuilt.siteConfig.origin, PREVIEW_ORIGIN);
    assert.equal(
      fs.readFileSync(path.join(envPreviewDir, "robots.txt"), "utf8"),
      "User-agent: *\nDisallow: /\n"
    );
    assert.equal(runChecks({ distDir: envPreviewDir }).ok, true);
  } finally {
    if (prevPreview === undefined) delete process.env.PREVIEW;
    else process.env.PREVIEW = prevPreview;
    if (prevOrigin === undefined) delete process.env.SITE_ORIGIN;
    else process.env.SITE_ORIGIN = prevOrigin;
    if (prevEnv === undefined) delete process.env.SITE_ENV;
    else process.env.SITE_ENV = prevEnv;
    fs.rmSync(envPreviewDir, { recursive: true, force: true });
  }
});

test("resolveSiteConfig and normalizeSiteOrigin validate SITE_ENV and origin URLs strictly", () => {
  assert.equal(normalizeSiteOrigin("https://feat.xiaoxiaodong.ai/"), "https://feat.xiaoxiaodong.ai");
  assert.equal(normalizeSiteOrigin("http://localhost:8787"), "http://localhost:8787");
  assert.equal(normalizeSiteOrigin("http://127.0.0.1:4173/"), "http://127.0.0.1:4173");

  assert.deepEqual(resolveSiteConfig({ env: {} }), {
    origin: DEFAULT_SITE_ORIGIN,
    siteEnv: "production",
    preview: false,
  });
  assert.deepEqual(
    resolveSiteConfig({ env: { PREVIEW: "1", SITE_ORIGIN: `${PREVIEW_ORIGIN}/` } }),
    {
      origin: PREVIEW_ORIGIN,
      siteEnv: "preview",
      preview: true,
    }
  );

  for (const badEnv of ["staging", "dev", "prod"]) {
    assert.throws(() => resolveSiteConfig({ siteEnv: badEnv }), RangeError);
  }

  for (const badOrigin of [
    "",
    "   ",
    null,
    "not-a-url",
    "http://feat.xiaoxiaodong.ai",
    "ftp://feat.xiaoxiaodong.ai",
    "javascript:alert(1)",
    "https://feat.xiaoxiaodong.ai/en",
    "https://feat.xiaoxiaodong.ai/?foo=1",
    "https://feat.xiaoxiaodong.ai/#top",
    "https://user:pass@feat.xiaoxiaodong.ai",
  ]) {
    assert.throws(
      () => normalizeSiteOrigin(badOrigin),
      RangeError,
      `Expected normalizeSiteOrigin to reject ${JSON.stringify(badOrigin)}`
    );
  }
});

test("check.mjs rejects unauthorized third-party URLs and bare version drift in built HTML", () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-seo-guard-"));
  try {
    buildSite({ outDir: workDir, siteEnv: "production" });
    const targetPath = path.join(workDir, "de", "index.html");
    const cleanHtml = fs.readFileSync(targetPath, "utf8");

    fs.writeFileSync(
      targetPath,
      cleanHtml.replace("</head>", '<script src="https://evil.example/x.js"></script></head>'),
      "utf8"
    );
    assert.throws(
      () => runChecks({ distDir: workDir, siteEnv: "production" }),
      /disallowed external URL on <script src="https:\/\/evil\.example\/x\.js">/
    );

    fs.writeFileSync(
      targetPath,
      cleanHtml.replace("</body>", '<a href="https://evil.example/">External</a></body>'),
      "utf8"
    );
    assert.throws(
      () => runChecks({ distDir: workDir, siteEnv: "production" }),
      /disallowed external URL on <a href="https:\/\/evil\.example\/">/
    );

    fs.writeFileSync(
      targetPath,
      cleanHtml.replace("</body>", "<p>Release 0.7.0</p></body>"),
      "utf8"
    );
    assert.throws(
      () => runChecks({ distDir: workDir, siteEnv: "production" }),
      /de\/index\.html: contains mismatched version "0\.7\.0"/
    );
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("site.css wraps every :hover selector inside @media (hover: hover)", () => {
  const cssSource = fs.readFileSync(path.join(SITE_DIR, "src", "site.css"), "utf8");
  const audit = findUnwrappedHoverRules(cssSource);
  assert.ok(audit.hoverSelectorCount > 0, "Expected site.css to contain at least one :hover rule");
  assert.deepEqual(
    audit.unwrapped,
    [],
    `Found :hover selector(s) outside @media (hover: hover): ${JSON.stringify(audit.unwrapped)}`
  );

  const brokenAudit = findUnwrappedHoverRules(`${cssSource}\n.leak:hover { color: red; }\n`);
  assert.deepEqual(brokenAudit.unwrapped, [".leak:hover"]);
});

test("404 pages reject injected aria-current=\"page\" in runChecks", () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-404-aria-"));
  try {
    buildSite({ outDir: workDir, siteEnv: "production" });
    const target404 = path.join(workDir, "en", "404.html");
    const cleanHtml = fs.readFileSync(target404, "utf8");
    const mutated = cleanHtml.replace(
      'data-lang-link="en" href="/en/"',
      'data-lang-link="en" href="/en/" aria-current="page"'
    );
    assert.notEqual(mutated, cleanHtml);
    fs.writeFileSync(target404, mutated, "utf8");

    assert.throws(
      () => runChecks({ distDir: workDir, siteEnv: "production" }),
      /en\/404\.html: 404 page must not emit aria-current="page"/
    );
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("_headers enforces security headers, non-overlapping cache rules, and preview vs production noindex polarity", () => {
  const prodHeaders = fs.readFileSync(path.join(prodDir, "_headers"), "utf8");
  const previewHeaders = fs.readFileSync(path.join(previewDir, "_headers"), "utf8");

  assert.equal(prodHeaders, renderHeaders({ preview: false }));
  assert.equal(previewHeaders, renderHeaders({ preview: true }));

  const globalProdBlock = prodHeaders.split("\n\n")[0];
  assert.ok(globalProdBlock.startsWith("/*\n"));
  assert.equal(/Cache-Control:/i.test(globalProdBlock), false, "/* must not emit Cache-Control");

  for (const required of [
    "X-Content-Type-Options: nosniff",
    "Referrer-Policy: strict-origin-when-cross-origin",
    "Content-Security-Policy: base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'",
    "Permissions-Policy: camera=(), microphone=(), geolocation=()",
    "/site.css\n  Cache-Control: public, max-age=31536000, immutable",
    "/app.js\n  Cache-Control: public, max-age=31536000, immutable",
    "/demo.js\n  Cache-Control: public, max-age=31536000, immutable",
    "/og/*\n  Cache-Control: public, max-age=86400",
    "/sitemap.xml\n  Cache-Control: public, max-age=3600",
    "/robots.txt\n  Cache-Control: public, max-age=3600",
  ]) {
    assert.ok(prodHeaders.includes(required), `prod _headers missing: ${required}`);
    assert.ok(previewHeaders.includes(required), `preview _headers missing: ${required}`);
  }

  assert.equal(/noindex/i.test(prodHeaders), false, "prod _headers must not contain noindex");
  assert.ok(
    previewHeaders.includes("X-Robots-Tag: noindex, nofollow"),
    "preview _headers must include X-Robots-Tag: noindex, nofollow"
  );

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-headers-guard-"));
  try {
    buildSite({ outDir: workDir, siteEnv: "production" });
    const headersPath = path.join(workDir, "_headers");

    fs.rmSync(headersPath);
    assert.throws(
      () => runChecks({ distDir: workDir, siteEnv: "production" }),
      /Missing _headers/
    );

    fs.writeFileSync(
      headersPath,
      renderHeaders({ preview: false }).replace(
        "  X-Content-Type-Options: nosniff",
        "  X-Content-Type-Options: nosniff\n  X-Robots-Tag: noindex, nofollow"
      ),
      "utf8"
    );
    assert.throws(
      () => runChecks({ distDir: workDir, siteEnv: "production" }),
      /_headers production build must not contain noindex/
    );

    buildSite({ outDir: workDir, siteEnv: "preview", siteOrigin: PREVIEW_ORIGIN });
    fs.writeFileSync(
      headersPath,
      renderHeaders({ preview: true }).replace("  X-Robots-Tag: noindex, nofollow\n", ""),
      "utf8"
    );
    assert.throws(
      () => runChecks({ distDir: workDir, siteEnv: "preview", siteOrigin: PREVIEW_ORIGIN }),
      /_headers preview build must include X-Robots-Tag: noindex, nofollow/
    );
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
