import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

import { BUDGET_GZIP_BYTES } from "../src/facts.js";
import { LANGS, SOURCE_LOCALE, home, notFoundFile, pageFile } from "../src/langs.js";
import { renderNotFoundPage, renderPage } from "../src/template.js";
import { validateLocaleParity } from "./l10n.mjs";
import { renderRobots, renderSitemap, resolveSiteConfig } from "./seo.mjs";

export { validateLocaleParity as validateContentParity } from "./l10n.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const SITE_DIR = path.resolve(SCRIPT_DIR, "..");

export function gzipSize(input) {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return gzipSync(buf, { level: 9 }).length;
}

export function renderHeaders({ preview = false } = {}) {
  const globalHeaders = [
    "  X-Content-Type-Options: nosniff",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "  Content-Security-Policy: base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'",
    "  Permissions-Policy: camera=(), microphone=(), geolocation=()",
  ];
  if (preview === true) {
    globalHeaders.push("  X-Robots-Tag: noindex, nofollow");
  }

  const blocks = [
    `/*\n${globalHeaders.join("\n")}`,
    "/site.css\n  Cache-Control: public, max-age=31536000, immutable",
    "/app.js\n  Cache-Control: public, max-age=31536000, immutable",
    "/demo.js\n  Cache-Control: public, max-age=31536000, immutable",
    "/og/*\n  Cache-Control: public, max-age=86400",
    "/sitemap.xml\n  Cache-Control: public, max-age=3600",
    "/robots.txt\n  Cache-Control: public, max-age=3600",
  ];

  return `${blocks.join("\n\n")}\n`;
}

export function buildSite({
  outDir = path.join(SITE_DIR, "dist"),
  contentDir = path.join(SITE_DIR, "content"),
  publicDir = path.join(SITE_DIR, "public"),
  siteOrigin,
  siteEnv,
  preview,
} = {}) {
  const siteConfig = resolveSiteConfig({ siteOrigin, siteEnv, preview });
  const enCopy = JSON.parse(fs.readFileSync(path.join(contentDir, `${SOURCE_LOCALE}.json`), "utf8"));
  const copies = {};

  for (const lang of LANGS) {
    const copy =
      lang.code === SOURCE_LOCALE
        ? enCopy
        : JSON.parse(fs.readFileSync(path.join(contentDir, `${lang.code}.json`), "utf8"));
    validateLocaleParity(enCopy, copy, "", lang.code);
    copies[lang.code] = copy;
  }

  const cssSource = fs.readFileSync(path.join(SITE_DIR, "src", "site.css"), "utf8");
  const demoSource = fs.readFileSync(path.join(SITE_DIR, "src", "demo.js"), "utf8");
  const appSource = fs.readFileSync(path.join(SITE_DIR, "src", "app.js"), "utf8");

  const assetVersion = createHash("sha256")
    .update(cssSource)
    .update("\n")
    .update(demoSource)
    .update("\n")
    .update(appSource)
    .digest("hex")
    .slice(0, 8);

  const builtAppSource = appSource.replace(
    /(from\s+["'])\.\/demo\.js(["'])/g,
    `$1./demo.js?v=${assetVersion}$2`
  );

  const resolvedOut = path.resolve(outDir);
  if (resolvedOut === path.parse(resolvedOut).root) {
    throw new Error(`Refusing to clean filesystem root: ${resolvedOut}`);
  }
  fs.rmSync(resolvedOut, { recursive: true, force: true });
  fs.mkdirSync(resolvedOut, { recursive: true });
  fs.writeFileSync(path.join(resolvedOut, "site.css"), cssSource, "utf8");
  fs.writeFileSync(path.join(resolvedOut, "demo.js"), demoSource, "utf8");
  fs.writeFileSync(path.join(resolvedOut, "app.js"), builtAppSource, "utf8");

  const sourceOgDir = path.join(publicDir, "og");
  if (fs.existsSync(sourceOgDir)) {
    const targetOgDir = path.join(resolvedOut, "og");
    fs.mkdirSync(targetOgDir, { recursive: true });
    for (const entry of fs.readdirSync(sourceOgDir)) {
      if (entry.endsWith(".png")) {
        fs.copyFileSync(path.join(sourceOgDir, entry), path.join(targetOgDir, entry));
      }
    }
  }

  const cssBytes = gzipSize(cssSource);
  const demoBytes = gzipSize(demoSource);
  const appBytes = gzipSize(builtAppSource);
  const jsBytes = appBytes + demoBytes;
  const budgets = {};

  for (const lang of LANGS) {
    const html = renderPage(copies[lang.code], lang, assetVersion, siteConfig);
    const outPath = path.join(resolvedOut, pageFile(lang.code));
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, html, "utf8");

    const notFoundHtml = renderNotFoundPage(copies[lang.code], lang, assetVersion, siteConfig);
    const notFoundPath = path.join(resolvedOut, notFoundFile(lang.code));
    fs.mkdirSync(path.dirname(notFoundPath), { recursive: true });
    fs.writeFileSync(notFoundPath, notFoundHtml, "utf8");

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
      budgetBytes: BUDGET_GZIP_BYTES,
    };
  }

  fs.writeFileSync(path.join(resolvedOut, "sitemap.xml"), renderSitemap(siteConfig.origin), "utf8");
  fs.writeFileSync(path.join(resolvedOut, "robots.txt"), renderRobots(siteConfig), "utf8");
  fs.writeFileSync(path.join(resolvedOut, "_headers"), renderHeaders(siteConfig), "utf8");

  return { outDir: resolvedOut, assetVersion, siteConfig, budgets };
}

function isMainModule() {
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isMainModule()) {
  const result = buildSite();
  console.log(
    `Built featctl site to ${result.outDir} (asset v=${result.assetVersion}, env=${result.siteConfig.siteEnv}, origin=${result.siteConfig.origin})`
  );
  for (const lang of LANGS) {
    const b = result.budgets[lang.code];
    console.log(
      `  [${lang.code}] ${b.route} gzip-9: HTML ${b.htmlBytes} B + CSS ${b.cssBytes} B + JS ${b.jsBytes} B (app ${b.appBytes} B + demo ${b.demoBytes} B) = ${b.totalBytes} B / ${b.budgetBytes} B`
    );
  }
}
