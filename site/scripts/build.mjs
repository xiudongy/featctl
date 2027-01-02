import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

import { BUDGET_GZIP_BYTES } from "../src/facts.js";
import { LANGS } from "../src/langs.js";
import { renderPage } from "../src/template.js";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const SITE_DIR = path.resolve(SCRIPT_DIR, "..");

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateContentParity(en, zh, prefix = "") {
  if (!isPlainObject(en) || !isPlainObject(zh)) {
    throw new Error(`Content at "${prefix || "<root>"}" must be plain objects in both locales.`);
  }

  const enKeys = Object.keys(en).sort();
  const zhKeys = Object.keys(zh).sort();
  const missingInZh = enKeys.filter((k) => !Object.hasOwn(zh, k));
  const missingInEn = zhKeys.filter((k) => !Object.hasOwn(en, k));

  if (missingInZh.length > 0 || missingInEn.length > 0) {
    const scope = prefix || "<root>";
    const parts = [];
    if (missingInZh.length > 0) parts.push(`missing in zh: ${missingInZh.join(", ")}`);
    if (missingInEn.length > 0) parts.push(`missing in en: ${missingInEn.join(", ")}`);
    throw new Error(`Content key mismatch at "${scope}": ${parts.join("; ")}`);
  }

  for (const key of enKeys) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    const enVal = en[key];
    const zhVal = zh[key];

    if (isPlainObject(enVal) || isPlainObject(zhVal)) {
      if (!isPlainObject(enVal) || !isPlainObject(zhVal)) {
        throw new Error(`Content type mismatch at "${fullKey}": expected object in both locales.`);
      }
      validateContentParity(enVal, zhVal, fullKey);
      continue;
    }

    if (typeof enVal !== "string" || enVal.trim().length === 0) {
      throw new Error(`Content leaf "${fullKey}" in en.json must be a non-empty string.`);
    }
    if (typeof zhVal !== "string" || zhVal.trim().length === 0) {
      throw new Error(`Content leaf "${fullKey}" in zh.json must be a non-empty string.`);
    }
  }
}

export function gzipSize(input) {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return gzipSync(buf, { level: 9 }).length;
}

export function buildSite({
  outDir = path.join(SITE_DIR, "dist"),
  contentDir = path.join(SITE_DIR, "content"),
} = {}) {
  const enCopy = JSON.parse(fs.readFileSync(path.join(contentDir, "en.json"), "utf8"));
  const zhCopy = JSON.parse(fs.readFileSync(path.join(contentDir, "zh.json"), "utf8"));
  validateContentParity(enCopy, zhCopy);

  const copies = { en: enCopy, zh: zhCopy };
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
  fs.mkdirSync(path.join(resolvedOut, "en"), { recursive: true });
  fs.writeFileSync(path.join(resolvedOut, "site.css"), cssSource, "utf8");
  fs.writeFileSync(path.join(resolvedOut, "demo.js"), demoSource, "utf8");
  fs.writeFileSync(path.join(resolvedOut, "app.js"), builtAppSource, "utf8");

  const cssBytes = gzipSize(cssSource);
  const demoBytes = gzipSize(demoSource);
  const appBytes = gzipSize(builtAppSource);
  const jsBytes = appBytes + demoBytes;
  const budgets = {};

  for (const lang of LANGS) {
    const html = renderPage(copies[lang.code], lang, assetVersion);
    const outPath = lang.code === "zh"
      ? path.join(outDir, "index.html")
      : path.join(outDir, lang.code, "index.html");
    fs.writeFileSync(outPath, html, "utf8");

    const htmlBytes = gzipSize(html);
    const totalBytes = htmlBytes + cssBytes + jsBytes;
    budgets[lang.code] = {
      route: lang.code === "zh" ? "/" : `/${lang.code}/`,
      htmlBytes,
      cssBytes,
      appBytes,
      demoBytes,
      jsBytes,
      totalBytes,
      budgetBytes: BUDGET_GZIP_BYTES,
    };
  }

  return { outDir, assetVersion, budgets };
}

function isMainModule() {
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isMainModule()) {
  const result = buildSite();
  console.log(`Built featctl site to ${result.outDir} (asset v=${result.assetVersion})`);
  for (const lang of LANGS) {
    const b = result.budgets[lang.code];
    console.log(
      `  [${lang.code}] ${b.route} gzip-9: HTML ${b.htmlBytes} B + CSS ${b.cssBytes} B + JS ${b.jsBytes} B (app ${b.appBytes} B + demo ${b.demoBytes} B) = ${b.totalBytes} B / ${b.budgetBytes} B`
    );
  }
}
