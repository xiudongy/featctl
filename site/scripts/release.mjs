import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { BUDGET_GZIP_BYTES, REPO_URL } from "../src/facts.js";
import { normalizeSiteOrigin } from "../src/head.js";
import { LANGS, pageFile } from "../src/langs.js";
import { SITE_DIR, buildSite } from "./build.mjs";
import { runChecks } from "./check.mjs";

export const PROD_HOST = "feat.xiaoxiaodong.ai";

export const FORBIDDEN_SIBLING_HOSTS = Object.freeze(["fix.xiaoxiaodong.ai"]);

export const FORBIDDEN_PAID_BINDINGS = Object.freeze([
  "main",
  "kv_namespaces",
  "d1_databases",
  "r2_buckets",
  "durable_objects",
  "analytics_engine_datasets",
  "queues",
  "vectorize",
  "hyperdrive",
  "ai",
  "browser",
  "ratelimits",
  "triggers",
  "services",
  "workflows",
  "containers",
  "send_email",
]);

export const RELEASE_TARGETS = Object.freeze({
  preview: Object.freeze({
    target: "preview",
    siteEnv: "preview",
    preview: true,
    configFile: "wrangler.preview.jsonc",
    expectedWorkerName: "featctl-site-preview",
    defaultOrigin: "https://featctl-site-preview.workers.dev",
    requiresCustomDomain: false,
    requiresWorkersDev: true,
  }),
  prod: Object.freeze({
    target: "prod",
    siteEnv: "production",
    preview: false,
    configFile: "wrangler.jsonc",
    expectedWorkerName: "featctl-site",
    expectedHost: PROD_HOST,
    defaultOrigin: `https://${PROD_HOST}`,
    requiresCustomDomain: true,
    requiresWorkersDev: false,
  }),
});

const VERSION_ID_RE = /^[A-Za-z0-9._-]+$/;
const COMPAT_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const URL_RE = /https?:\/\/[^\s"'<>()`]+/gi;
const PROTO_REL_ATTR_RE = /\b(?:src|href|action|poster|data|content)\s*=\s*["'](\/\/[^/"'\s>]+)/gi;
const PROTO_REL_CSS_RE = /\burl\(\s*["']?(\/\/[^/"'\s)]+)/gi;
const PROTO_REL_JS_RE = /\b(?:fetch|import)\s*\(\s*["'`](\/\/[^/"'`\s)]+)/gi;
const PROTO_REL_ESM_RE = /\b(?:import|from)\s+["'](\/\/[^/"'\s;]+)/gi;

const ALLOWED_DIST_EXTENSIONS = new Set([".html", ".css", ".js", ".xml", ".txt", ".png"]);
const TEXT_SCAN_EXTENSIONS = new Set([".html", ".css", ".js", ".xml", ".txt", ".json", ".svg"]);
const ALLOWED_XML_NAMESPACES = new Set([
  "http://www.w3.org/2000/svg",
  "http://www.sitemaps.org/schemas/sitemap/0.9",
  "http://www.w3.org/1999/xhtml",
]);
const LANDING_PAGE_FILES = new Set(LANGS.map((lang) => pageFile(lang.code)));

const VALUE_OPTIONS = new Set([
  "--target",
  "--origin",
  "--version-id",
  "--previous-version",
  "--config",
  "--out-dir",
]);

function getReleaseTarget(target) {
  if (typeof target !== "string" || !Object.hasOwn(RELEASE_TARGETS, target)) {
    throw new RangeError(`Invalid release target: ${String(target)} (expected "preview" or "prod")`);
  }
  return RELEASE_TARGETS[target];
}

function validateVersionToken(value, flagName) {
  if (typeof value !== "string" || !VERSION_ID_RE.test(value)) {
    throw new RangeError(
      `Invalid ${flagName}: ${JSON.stringify(value)} (expected /^[A-Za-z0-9._-]+$/)`
    );
  }
  return value;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isRepoUrl(url) {
  return url === REPO_URL || url.startsWith(`${REPO_URL}/`) || url === `${REPO_URL}.git`;
}

function isOriginUrl(url, origin) {
  return url === origin || url.startsWith(`${origin}/`);
}

function matchesHostOrSubdomain(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

export function stripJsoncComments(source) {
  if (typeof source !== "string") {
    throw new TypeError("JSONC source must be a string");
  }

  let out = "";
  let inString = false;
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < len) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && source[i + 1] === "/") {
      i += 2;
      while (i < len && source[i] !== "\n" && source[i] !== "\r") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) {
        throw new SyntaxError("Unterminated block comment in JSONC");
      }
      i = end + 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

export function parseJsonc(source, label = "JSONC") {
  try {
    return JSON.parse(stripJsoncComments(source));
  } catch (err) {
    throw new SyntaxError(`Failed to parse ${label}: ${err.message}`);
  }
}

export function parseReleaseArgs(argv = [], env = process.env) {
  let help = false;
  let target = "preview";
  let mode = "deploy";
  let seenDryRun = false;
  let seenExecute = false;
  let skipVerify = false;
  let explicitOrigin = null;
  let versionId = null;
  let previousVersion = null;
  let configPath = null;
  let outDir = null;

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (raw === "--help" || raw === "-h") {
      help = true;
      continue;
    }
    if (raw === "--dry-run") {
      seenDryRun = true;
      continue;
    }
    if (raw === "--execute") {
      seenExecute = true;
      continue;
    }
    if (raw === "--no-verify") {
      skipVerify = true;
      continue;
    }
    if (raw === "--rollback") {
      mode = "rollback";
      continue;
    }

    let flag = raw;
    let value;
    const eqIdx = raw.indexOf("=");
    if (eqIdx !== -1 && raw.startsWith("--")) {
      flag = raw.slice(0, eqIdx);
      value = raw.slice(eqIdx + 1);
    }

    if (VALUE_OPTIONS.has(flag)) {
      if (value === undefined) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("-")) {
          throw new RangeError(`Missing value for option ${flag}`);
        }
        value = next;
        i += 1;
      }
      if (value.trim() === "") {
        throw new RangeError(`Empty value for option ${flag}`);
      }

      if (flag === "--target") {
        getReleaseTarget(value);
        target = value;
      } else if (flag === "--origin") {
        explicitOrigin = value;
      } else if (flag === "--version-id") {
        versionId = validateVersionToken(value, "--version-id");
      } else if (flag === "--previous-version") {
        previousVersion = validateVersionToken(value, "--previous-version");
      } else if (flag === "--config") {
        configPath = value;
      } else if (flag === "--out-dir") {
        outDir = value;
      }
      continue;
    }

    throw new RangeError(`Unknown option or argument: ${raw}`);
  }

  if (seenDryRun && seenExecute) {
    throw new RangeError("Cannot combine --dry-run and --execute");
  }
  if (skipVerify && seenExecute) {
    throw new RangeError("Cannot combine --no-verify with --execute");
  }

  const spec = getReleaseTarget(target);
  const envOrigin = typeof env?.SITE_ORIGIN === "string" && env.SITE_ORIGIN.trim() !== ""
    ? env.SITE_ORIGIN.trim()
    : null;
  const origin = explicitOrigin ?? envOrigin ?? spec.defaultOrigin;

  return {
    help,
    target: spec.target,
    mode,
    dryRun: !seenExecute,
    skipVerify,
    origin,
    versionId,
    previousVersion,
    configPath,
    outDir,
  };
}

export function validateReleaseOrigin(target, rawOrigin) {
  const spec = getReleaseTarget(target);
  const normalized = normalizeSiteOrigin(rawOrigin);
  const parsed = new URL(normalized);

  if (parsed.protocol !== "https:") {
    throw new RangeError(`Release origin for ${spec.target} must use https: ${rawOrigin}`);
  }
  if (parsed.port !== "") {
    throw new RangeError(`Release origin for ${spec.target} must not specify a port: ${rawOrigin}`);
  }

  const host = parsed.hostname.toLowerCase();
  for (const forbidden of FORBIDDEN_SIBLING_HOSTS) {
    if (matchesHostOrSubdomain(host, forbidden)) {
      throw new RangeError(
        `Release origin must not target forbidden sibling host ${forbidden}: ${rawOrigin}`
      );
    }
  }

  if (spec.target === "prod") {
    if (host !== PROD_HOST) {
      throw new RangeError(
        `Production release origin host must strictly equal ${PROD_HOST} (got "${host}")`
      );
    }
    return normalized;
  }

  if (matchesHostOrSubdomain(host, PROD_HOST)) {
    throw new RangeError(
      `Preview release origin must not target production host ${PROD_HOST}: ${rawOrigin}`
    );
  }
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.startsWith("[") ||
    IPV4_RE.test(host)
  ) {
    throw new RangeError(`Preview release origin must not use localhost or an IP literal: ${rawOrigin}`);
  }
  if (!host.endsWith(".workers.dev") || host === "workers.dev" || host.startsWith(".")) {
    throw new RangeError(
      `Preview release origin host must be a *.workers.dev subdomain (got "${host}")`
    );
  }

  return normalized;
}

export function validateWranglerConfig(target, config, label = "") {
  const spec = getReleaseTarget(target);
  const nameLabel = label || spec.configFile;
  const errors = [];

  if (!isPlainObject(config)) {
    throw new Error(`Invalid wrangler config (${nameLabel}): root value must be a JSON object`);
  }

  if (typeof config.name !== "string" || config.name.trim() === "") {
    errors.push(`name must be "${spec.expectedWorkerName}"`);
  } else {
    if (/fixctl/i.test(config.name)) {
      errors.push(`name "${config.name}" must stay isolated from fixctl`);
    }
    if (config.name !== spec.expectedWorkerName) {
      errors.push(`name "${config.name}" != expected "${spec.expectedWorkerName}"`);
    }
  }

  if (typeof config.compatibility_date !== "string" || !COMPAT_DATE_RE.test(config.compatibility_date)) {
    errors.push(`compatibility_date must match YYYY-MM-DD (got ${JSON.stringify(config.compatibility_date)})`);
  }

  if (!isPlainObject(config.assets)) {
    errors.push('assets must be an object with directory "./dist" and not_found_handling "404-page"');
  } else {
    if (config.assets.directory !== "./dist") {
      errors.push(`assets.directory must be "./dist" (got ${JSON.stringify(config.assets.directory)})`);
    }
    if (config.assets.not_found_handling !== "404-page") {
      errors.push(
        `assets.not_found_handling must be "404-page" (got ${JSON.stringify(config.assets.not_found_handling)})`
      );
    }
    if (Object.hasOwn(config.assets, "binding") && config.assets.binding !== undefined) {
      errors.push("assets.binding is forbidden for a pure static assets Worker");
    }
  }

  if (config.preview_urls !== false) {
    errors.push(`preview_urls must be false (got ${JSON.stringify(config.preview_urls)})`);
  }

  if (typeof config.$schema === "string" && config.$schema.includes("node_modules")) {
    errors.push(`$schema must not reference nonexistent node_modules (${config.$schema})`);
  }

  for (const key of FORBIDDEN_PAID_BINDINGS) {
    if (Object.hasOwn(config, key) && config[key] !== undefined) {
      errors.push(`forbidden binding or Worker entry "${key}" is not allowed`);
    }
  }
  if (Object.hasOwn(config, "route") && config.route !== undefined) {
    errors.push('legacy "route" field is not allowed');
  }
  if (Object.hasOwn(config, "env") && config.env !== undefined) {
    errors.push('nested "env" overrides are not allowed; use separate config files');
  }

  if (spec.target === "preview") {
    if (config.workers_dev !== true) {
      errors.push(`preview config must set workers_dev: true (got ${JSON.stringify(config.workers_dev)})`);
    }
    if (config.routes !== undefined) {
      if (!Array.isArray(config.routes) || config.routes.length > 0) {
        errors.push("preview config must not declare routes or custom_domain");
      }
    }
  } else {
    if (config.workers_dev !== false) {
      errors.push(`prod config must set workers_dev: false (got ${JSON.stringify(config.workers_dev)})`);
    }
    if (!Array.isArray(config.routes) || config.routes.length !== 1) {
      errors.push(`prod config must declare exactly one custom_domain route for ${PROD_HOST}`);
    } else {
      const route = config.routes[0];
      if (!isPlainObject(route)) {
        errors.push("prod routes[0] must be an object");
      } else {
        if (route.pattern !== PROD_HOST) {
          errors.push(`prod routes[0].pattern must be "${PROD_HOST}" (got ${JSON.stringify(route.pattern)})`);
        }
        if (route.custom_domain !== true) {
          errors.push(
            `prod routes[0].custom_domain must be true (got ${JSON.stringify(route.custom_domain)})`
          );
        }
        const extraKeys = Object.keys(route).filter((k) => k !== "pattern" && k !== "custom_domain");
        if (extraKeys.length > 0) {
          errors.push(`prod routes[0] contains unexpected keys: ${extraKeys.join(", ")}`);
        }
      }
    }
  }

  const serialized = JSON.stringify(config);
  for (const forbidden of FORBIDDEN_SIBLING_HOSTS) {
    if (serialized.toLowerCase().includes(forbidden.toLowerCase())) {
      errors.push(`config must not reference forbidden sibling host ${forbidden}`);
    }
  }
  for (const match of serialized.matchAll(URL_RE)) {
    errors.push(`config must not contain external http(s) URL "${match[0]}"`);
  }

  if (errors.length > 0) {
    throw new Error(`Invalid wrangler config (${nameLabel}):\n- ${errors.join("\n- ")}`);
  }

  return {
    ok: true,
    target: spec.target,
    workerName: config.name,
    config,
  };
}

function walkFiles(rootDir) {
  const results = [];
  const symlinks = [];

  function visit(currentDir, relPrefix) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        symlinks.push(relPath);
        continue;
      }
      if (entry.isDirectory()) {
        visit(fullPath, relPath);
      } else if (entry.isFile()) {
        results.push({ relPath, fullPath });
      }
    }
  }

  visit(rootDir, "");
  return { files: results, symlinks };
}

function scanProtocolRelativeUrls(content, relPath, errors) {
  for (const re of [PROTO_REL_ATTR_RE, PROTO_REL_CSS_RE, PROTO_REL_JS_RE, PROTO_REL_ESM_RE]) {
    re.lastIndex = 0;
    for (const match of content.matchAll(re)) {
      errors.push(`${relPath}: disallowed protocol-relative external URL "${match[1]}"`);
    }
  }
}

function scanHtmlScriptsForUrls(html, relPath, errors) {
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = match[1];
    const body = match[2];
    const combined = `${attrs}\n${body}`;
    for (const urlMatch of combined.matchAll(URL_RE)) {
      errors.push(`${relPath}: <script> must not contain external URL "${urlMatch[0]}"`);
    }
    for (const protoMatch of attrs.matchAll(/\bsrc\s*=\s*["'](\/\/[^/"'\s>]+)/gi)) {
      errors.push(`${relPath}: <script> must not reference protocol-relative URL "${protoMatch[1]}"`);
    }
    for (const protoMatch of body.matchAll(PROTO_REL_JS_RE)) {
      errors.push(`${relPath}: <script> body must not reference protocol-relative URL "${protoMatch[1]}"`);
    }
  }
}

function scanFileUrls(content, relPath, { isLandingHtml, isHtml, isProd, origin }, errors) {
  scanProtocolRelativeUrls(content, relPath, errors);

  if (isHtml) {
    scanHtmlScriptsForUrls(content, relPath, errors);
  }

  const lower = content.toLowerCase();
  for (const forbidden of FORBIDDEN_SIBLING_HOSTS) {
    if (lower.includes(forbidden.toLowerCase())) {
      errors.push(`${relPath}: must not reference forbidden sibling host ${forbidden}`);
    }
  }

  if (isProd) {
    if (lower.includes(".workers.dev")) {
      errors.push(`${relPath}: production bundle must not reference .workers.dev`);
    }
  } else if (lower.includes(PROD_HOST.toLowerCase())) {
    errors.push(`${relPath}: preview bundle must not reference production host ${PROD_HOST}`);
  }

  const ext = path.extname(relPath).toLowerCase();
  for (const match of content.matchAll(URL_RE)) {
    const url = match[0];

    if (relPath === "sitemap.xml") {
      if (isOriginUrl(url, origin) || ALLOWED_XML_NAMESPACES.has(url)) continue;
      errors.push(`${relPath}: disallowed external URL "${url}"`);
      continue;
    }

    if (relPath === "robots.txt") {
      if (isProd && url === `${origin}/sitemap.xml`) continue;
      errors.push(`${relPath}: disallowed external URL "${url}"`);
      continue;
    }

    if (isHtml) {
      if (isRepoUrl(url) || url === "http://www.w3.org/2000/svg") continue;
      if (isLandingHtml && isOriginUrl(url, origin)) continue;
      errors.push(`${relPath}: disallowed external URL "${url}"`);
      continue;
    }

    if (ext === ".js") {
      if (url === "http://www.w3.org/2000/svg") continue;
      errors.push(`${relPath}: disallowed external URL "${url}"`);
      continue;
    }

    if (ext === ".svg" && ALLOWED_XML_NAMESPACES.has(url)) {
      continue;
    }

    errors.push(`${relPath}: disallowed external URL "${url}"`);
  }
}

export function validateReleaseBundle({
  target,
  distDir,
  siteOrigin,
  repoRoot = path.resolve(SITE_DIR, ".."),
} = {}) {
  const spec = getReleaseTarget(target);
  const origin = validateReleaseOrigin(spec.target, siteOrigin ?? spec.defaultOrigin);
  const resolvedDist = path.resolve(distDir);

  if (!fs.existsSync(resolvedDist) || !fs.statSync(resolvedDist).isDirectory()) {
    throw new Error(`Release bundle directory does not exist: ${resolvedDist}`);
  }

  const errors = [];
  let checkResult = null;
  try {
    checkResult = runChecks({
      distDir: resolvedDist,
      repoRoot,
      siteOrigin: origin,
      siteEnv: spec.siteEnv,
      preview: spec.preview,
    });
  } catch (err) {
    errors.push(err.message);
  }

  const isProd = spec.target === "prod";
  const { files, symlinks } = walkFiles(resolvedDist);

  for (const link of symlinks) {
    errors.push(`dist contains disallowed symlink: ${link}`);
  }

  for (const { relPath, fullPath } of files) {
    const segments = relPath.split("/");
    if (segments.some((seg) => seg.startsWith("."))) {
      errors.push(`${relPath}: hidden or sensitive file is not allowed in release bundle`);
    }

    const ext = path.extname(relPath).toLowerCase();
    const isRootHeaders = relPath === "_headers";
    if (!isRootHeaders && !ALLOWED_DIST_EXTENSIONS.has(ext)) {
      errors.push(`${relPath}: unexpected file extension "${ext || "<none>"}" in release bundle`);
    }

    if (isRootHeaders || TEXT_SCAN_EXTENSIONS.has(ext)) {
      const content = fs.readFileSync(fullPath, "utf8");
      scanFileUrls(
        content,
        relPath,
        {
          isLandingHtml: LANDING_PAGE_FILES.has(relPath),
          isHtml: ext === ".html",
          isProd,
          origin,
        },
        errors
      );
    }
  }

  const robotsPath = path.join(resolvedDist, "robots.txt");
  if (fs.existsSync(robotsPath)) {
    const robots = fs.readFileSync(robotsPath, "utf8");
    if (isProd) {
      if (/disallow:\s*\//i.test(robots)) {
        errors.push("robots.txt: production bundle must not contain Disallow: /");
      }
      if (!/^Allow:\s*\/$/m.test(robots)) {
        errors.push("robots.txt: production bundle must contain Allow: /");
      }
      if (!robots.includes(`Sitemap: ${origin}/sitemap.xml`)) {
        errors.push(`robots.txt: production bundle must declare Sitemap: ${origin}/sitemap.xml`);
      }
    } else {
      if (!/^Disallow:\s*\/$/m.test(robots)) {
        errors.push("robots.txt: preview bundle must contain Disallow: /");
      }
      if (/^Sitemap:/im.test(robots)) {
        errors.push("robots.txt: preview bundle must not declare Sitemap");
      }
    }
  }

  const headersPath = path.join(resolvedDist, "_headers");
  if (fs.existsSync(headersPath)) {
    const headers = fs.readFileSync(headersPath, "utf8");
    if (isProd) {
      if (/noindex/i.test(headers)) {
        errors.push("_headers: production bundle must not contain noindex");
      }
    } else if (!headers.includes("X-Robots-Tag: noindex, nofollow")) {
      errors.push("_headers: preview bundle must include X-Robots-Tag: noindex, nofollow");
    }
  }

  for (const lang of LANGS) {
    const rel = pageFile(lang.code);
    const fullPath = path.join(resolvedDist, rel);
    if (!fs.existsSync(fullPath)) continue;
    const html = fs.readFileSync(fullPath, "utf8");
    const headHtml = html.match(/<head>([\s\S]*?)<\/head>/i)?.[1] || "";

    if (isProd) {
      if (/noindex/i.test(headHtml) || /<meta\b[^>]*noindex/i.test(html)) {
        errors.push(`${rel}: production landing page must not contain noindex`);
      }
    } else if (!html.includes('<meta name="robots" content="noindex, nofollow">')) {
      errors.push(`${rel}: preview landing page must include <meta name="robots" content="noindex, nofollow">`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`Release bundle validation failed (${spec.target}):\n- ${errors.join("\n- ")}`);
  }

  return {
    ok: true,
    target: spec.target,
    siteEnv: spec.siteEnv,
    origin,
    fileCount: files.length,
    files: files.map((f) => f.relPath),
    budgets: checkResult?.budgets ?? {},
  };
}

export function buildRollbackCommand(configFile, versionId) {
  if (typeof configFile !== "string" || configFile.trim() === "") {
    throw new RangeError("configFile must be a non-empty string");
  }
  const cleanConfig = configFile.trim();
  if (versionId !== undefined && versionId !== null && versionId !== "") {
    const cleanId = validateVersionToken(String(versionId), "versionId");
    return `npx wrangler rollback ${cleanId} --config ${cleanConfig}`;
  }
  return `npx wrangler rollback <PREVIOUS_VERSION_ID> --config ${cleanConfig}`;
}

export function extractLatestVersionId(output) {
  if (typeof output !== "string" || output.trim() === "") return null;
  const versionIdMatches = [...output.matchAll(/\bVersion\s+ID\s*:\s*([A-Za-z0-9._-]+)/gi)];
  if (versionIdMatches.length > 0) {
    return versionIdMatches[versionIdMatches.length - 1][1];
  }
  const versionsLineMatches = [
    ...output.matchAll(/\bVersion\(s\)\s*:\s*(?:\(\d+%\)\s+)?([A-Za-z0-9._-]+)/gi),
  ];
  if (versionsLineMatches.length > 0) {
    return versionsLineMatches[versionsLineMatches.length - 1][1];
  }
  const deploymentMatches = [...output.matchAll(/\bDeployment\s+ID\s*:\s*([A-Za-z0-9._-]+)/gi)];
  if (deploymentMatches.length > 0) {
    return deploymentMatches[deploymentMatches.length - 1][1];
  }
  return null;
}

export function defaultExec(cmd, args, { cwd, capture = false } = {}) {
  if (capture) {
    return execFileSync(cmd, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
  execFileSync(cmd, args, {
    cwd,
    stdio: "inherit",
  });
  return "";
}

export function isWorkerNotFoundError(err) {
  const detail = [err?.message, err?.stderr, err?.stdout]
    .filter((part) => typeof part === "string" && part.trim() !== "")
    .join("\n");
  return /\b10007\b|script not found|(?:worker|script)\b[^\n]*does not exist|could not find.*worker|no deployments found/i.test(
    detail
  );
}

export function buildVerifyEnv(env = process.env) {
  const cleanEnv = { ...env };
  delete cleanEnv.SITE_ORIGIN;
  delete cleanEnv.SITE_ENV;
  delete cleanEnv.PREVIEW;
  return cleanEnv;
}

export function runSiteVerify({ siteDir = SITE_DIR, env = process.env } = {}) {
  try {
    execFileSync("npm", ["run", "verify"], {
      cwd: siteDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: buildVerifyEnv(env),
    });
  } catch (err) {
    const detail = [err.stderr, err.stdout]
      .filter((part) => typeof part === "string" && part.trim() !== "")
      .join("\n")
      .trim();
    throw new Error(
      detail ? `Pre-release npm run verify failed:\n${detail}` : `Pre-release npm run verify failed: ${err.message}`
    );
  }
  return { ran: true };
}

function formatHelp() {
  return [
    "Usage: node scripts/release.mjs [options]",
    "",
    "Options:",
    "  --target <preview|prod>      Release target (default: preview)",
    "  --origin <https-url>         Override SITE_ORIGIN (validated against target)",
    "  --dry-run                    Validate and print plan without deploying (default)",
    "  --execute                    Execute wrangler deploy or rollback",
    "  --no-verify                  Skip npm run verify in dry-run mode only",
    "  --rollback                   Run rollback mode instead of deploy mode",
    "  --version-id <id>            Target version ID for rollback",
    "  --previous-version <id>      Recorded previous version ID for rollback command",
    "  --config <path>              Override wrangler config file path",
    "  --out-dir <path>             Override build output directory",
    "  -h, --help                   Show this help text",
  ].join("\n");
}

function firstLaunchNote(spec) {
  if (spec.requiresCustomDomain) {
    return `if ${spec.expectedWorkerName} has no prior deployment yet, undo launch by removing the ${spec.expectedHost} custom domain route or deleting the Worker in Cloudflare.`;
  }
  return `if ${spec.expectedWorkerName} has no prior deployment yet, undo launch by deleting the preview Worker in Cloudflare.`;
}

export function runRelease(options = {}, deps = {}) {
  const siteDir = deps.siteDir ?? SITE_DIR;
  const repoRoot = deps.repoRoot ?? path.resolve(siteDir, "..");
  const exec = deps.exec ?? defaultExec;
  const runVerify = deps.runVerify ?? runSiteVerify;
  const log = deps.log ?? ((line) => console.log(line));

  const spec = getReleaseTarget(options.target ?? "preview");
  const mode = options.mode ?? "deploy";
  if (mode !== "deploy" && mode !== "rollback") {
    throw new RangeError(`Invalid release mode: ${String(mode)}`);
  }
  const dryRun = options.dryRun !== undefined ? Boolean(options.dryRun) : true;
  const skipVerify = Boolean(options.skipVerify);
  if (skipVerify && !dryRun) {
    throw new RangeError("Cannot combine --no-verify with --execute");
  }
  const versionId = options.versionId
    ? validateVersionToken(options.versionId, "versionId")
    : null;
  const previousVersion = options.previousVersion
    ? validateVersionToken(options.previousVersion, "previousVersion")
    : null;

  const configArg = options.configPath || spec.configFile;
  const configFullPath = path.resolve(siteDir, configArg);
  if (!fs.existsSync(configFullPath)) {
    throw new Error(`Missing wrangler config file: ${configFullPath}`);
  }
  const parsedConfig = parseJsonc(fs.readFileSync(configFullPath, "utf8"), configArg);
  validateWranglerConfig(spec.target, parsedConfig, configArg);

  const recordVersionsCmd = `npx wrangler deployments list --config ${configArg}`;
  const rollbackLatestCmd = `npx wrangler rollback --config ${configArg}`;

  if (mode === "rollback") {
    const rollbackTargetId = versionId || previousVersion || null;
    const rollbackCmd = buildRollbackCommand(configArg, rollbackTargetId);
    const commands = {
      recordVersionsCmd,
      rollbackCmd,
      rollbackLatestCmd,
    };

    if (dryRun) {
      log(`featctl release rollback [DRY-RUN]`);
      log(`  target: ${spec.target} (worker: ${spec.expectedWorkerName})`);
      log(`  config: ${configArg}`);
      log(`  list versions: ${recordVersionsCmd}`);
      log(`  rollback cmd: ${rollbackCmd}`);
      log(`  rollback previous: ${rollbackLatestCmd}`);
      log(`  first-launch note: ${firstLaunchNote(spec)}`);
      log(`  status: dry-run complete (no remote Cloudflare commands executed)`);
      return {
        ok: true,
        mode: "rollback",
        dryRun: true,
        executed: false,
        target: spec.target,
        workerName: spec.expectedWorkerName,
        configFile: configArg,
        versionId: rollbackTargetId,
        commands,
      };
    }

    const rollbackArgs = ["wrangler", "rollback"];
    if (rollbackTargetId) {
      rollbackArgs.push(rollbackTargetId);
    }
    rollbackArgs.push("--config", configArg);
    exec("npx", rollbackArgs, { cwd: siteDir, capture: false });

    log(`featctl release rollback [EXECUTED]`);
    log(`  target: ${spec.target} (worker: ${spec.expectedWorkerName})`);
    log(`  config: ${configArg}`);
    log(`  command: npx ${rollbackArgs.join(" ")}`);

    return {
      ok: true,
      mode: "rollback",
      dryRun: false,
      executed: true,
      target: spec.target,
      workerName: spec.expectedWorkerName,
      configFile: configArg,
      versionId: rollbackTargetId,
      commands,
    };
  }

  const origin = validateReleaseOrigin(spec.target, options.origin ?? spec.defaultOrigin);
  if (!skipVerify) {
    runVerify({ siteDir, repoRoot, dryRun, target: spec.target });
  }

  const configuredAssetsDir = path.resolve(siteDir, parsedConfig.assets.directory);
  let buildOutDir;
  let isTempStaging = false;
  if (options.outDir) {
    buildOutDir = path.resolve(siteDir, options.outDir);
    if (!dryRun && buildOutDir !== configuredAssetsDir) {
      throw new RangeError(
        `--execute deploy requires output directory to match wrangler assets.directory (${configuredAssetsDir}), got ${buildOutDir}`
      );
    }
  } else if (dryRun) {
    buildOutDir = fs.mkdtempSync(path.join(os.tmpdir(), `featctl-release-${spec.target}-`));
    isTempStaging = true;
  } else {
    buildOutDir = configuredAssetsDir;
  }

  let buildResult;
  let bundleResult;
  try {
    buildResult = buildSite({
      outDir: buildOutDir,
      siteOrigin: origin,
      siteEnv: spec.siteEnv,
      preview: spec.preview,
    });
    bundleResult = validateReleaseBundle({
      target: spec.target,
      distDir: buildOutDir,
      siteOrigin: origin,
      repoRoot,
    });
  } finally {
    if (isTempStaging) {
      fs.rmSync(buildOutDir, { recursive: true, force: true });
    }
  }

  const maxGzipBytes = Math.max(
    ...Object.values(buildResult.budgets).map((entry) => entry.totalBytes)
  );
  const deployCmd = `npx wrangler deploy --config ${configArg}`;
  const initialPrevVersion = previousVersion || versionId || null;
  const rollbackCmd = buildRollbackCommand(configArg, initialPrevVersion);

  if (dryRun) {
    const commands = {
      recordVersionsCmd,
      deployCmd,
      rollbackCmd,
      rollbackLatestCmd,
    };
    log(`featctl release deploy [DRY-RUN]`);
    log(`  target: ${spec.target} (env: ${spec.siteEnv}, worker: ${spec.expectedWorkerName})`);
    log(`  config: ${configArg}`);
    log(`  origin: ${origin}`);
    log(
      `  bundle: ${bundleResult.fileCount} files verified (asset v=${buildResult.assetVersion}, max gzip-9=${maxGzipBytes} B / ${BUDGET_GZIP_BYTES} B)`
    );
    log(`  record versions: ${recordVersionsCmd}`);
    log(`  deploy cmd: ${deployCmd}`);
    log(`  rollback cmd: ${rollbackCmd}`);
    log(`  rollback previous: ${rollbackLatestCmd}`);
    log(`  first-launch note: ${firstLaunchNote(spec)}`);
    log(`  status: dry-run complete (no remote Cloudflare commands executed)`);

    return {
      ok: true,
      mode: "deploy",
      dryRun: true,
      executed: false,
      target: spec.target,
      siteEnv: spec.siteEnv,
      workerName: spec.expectedWorkerName,
      configFile: configArg,
      origin,
      assetVersion: buildResult.assetVersion,
      fileCount: bundleResult.fileCount,
      maxGzipBytes,
      budgetBytes: BUDGET_GZIP_BYTES,
      previousVersion: initialPrevVersion,
      commands,
    };
  }

  let listedOutput = "";
  try {
    const out = exec("npx", ["wrangler", "deployments", "list", "--config", configArg], {
      cwd: siteDir,
      capture: true,
    });
    if (typeof out === "string") {
      listedOutput = out;
    }
  } catch (err) {
    if (!isWorkerNotFoundError(err)) {
      throw new Error(
        `Failed to record current Cloudflare deployments before deploy (aborted): ${err.message}`
      );
    }
    listedOutput = "";
  }

  const capturedVersion = previousVersion || extractLatestVersionId(listedOutput) || versionId || null;
  const finalRollbackCmd = buildRollbackCommand(configArg, capturedVersion);

  exec("npx", ["wrangler", "deploy", "--config", configArg], { cwd: siteDir, capture: false });

  const commands = {
    recordVersionsCmd,
    deployCmd,
    rollbackCmd: finalRollbackCmd,
    rollbackLatestCmd,
  };

  log(`featctl release deploy [EXECUTED]`);
  log(`  target: ${spec.target} (env: ${spec.siteEnv}, worker: ${spec.expectedWorkerName})`);
  log(`  config: ${configArg}`);
  log(`  origin: ${origin}`);
  log(`  previous version: ${capturedVersion ?? "<none recorded (first launch)>"}`);
  log(`  rollback cmd: ${finalRollbackCmd}`);
  log(`  rollback previous: ${rollbackLatestCmd}`);

  return {
    ok: true,
    mode: "deploy",
    dryRun: false,
    executed: true,
    target: spec.target,
    siteEnv: spec.siteEnv,
    workerName: spec.expectedWorkerName,
    configFile: configArg,
    origin,
    assetVersion: buildResult.assetVersion,
    fileCount: bundleResult.fileCount,
    maxGzipBytes,
    budgetBytes: BUDGET_GZIP_BYTES,
    previousVersion: capturedVersion,
    commands,
  };
}

function isMainModule() {
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isMainModule()) {
  try {
    const parsed = parseReleaseArgs(process.argv.slice(2), process.env);
    if (parsed.help) {
      console.log(formatHelp());
    } else {
      runRelease(parsed);
    }
  } catch (err) {
    console.error(`Release error: ${err.message}`);
    process.exit(1);
  }
}
