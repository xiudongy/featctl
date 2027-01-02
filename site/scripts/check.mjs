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
import { LANGS, home } from "../src/langs.js";
import { SITE_DIR, gzipSize, validateContentParity } from "./build.mjs";

const REQUIRED_CLI_TOKENS = Object.freeze([
  "featctl init",
  "--force",
  "forge.provider",
  "/featctl TASK-7",
  "featctl preview TASK-7 --stage design --approve",
  "[checker].enforce",
  "request_changes",
  "featctl ship",
  "protected_invariant_paths",
  "[checker].command",
  "featctl check TASK-7 --pack",
  "--result-file",
  "featctl bundle TASK-7 --explain",
  "ready_to_ship",
  "blockers",
  "featctl ship TASK-7 --dry-run",
  "forge.auto_merge",
]);

function collectLeaves(obj, out = []) {
  for (const value of Object.values(obj)) {
    if (typeof value === "string") {
      out.push(value);
    } else if (value && typeof value === "object") {
      collectLeaves(value, out);
    }
  }
  return out;
}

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
    errors.push(`pyproject.toml requires-python (${reqPython}) != facts.REQUIREMENTS.python (${REQUIREMENTS.python})`);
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
    errors.push(`config.VALID_FORGES (${configForges.join(",")}) != facts.FORGES (${[...FORGES].sort().join(",")})`);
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

function checkContent(contentDir, errors) {
  const enCopy = JSON.parse(fs.readFileSync(path.join(contentDir, "en.json"), "utf8"));
  const zhCopy = JSON.parse(fs.readFileSync(path.join(contentDir, "zh.json"), "utf8"));

  try {
    validateContentParity(enCopy, zhCopy);
  } catch (err) {
    errors.push(err.message);
  }

  for (const [locale, copy] of Object.entries({ en: enCopy, zh: zhCopy })) {
    const leaves = collectLeaves(copy);
    const joined = leaves.join("\n");
    for (const m of joined.matchAll(/\bv?(\d+\.\d+\.\d+)\b/g)) {
      if (m[1] !== VERSION) {
        errors.push(`${locale}.json contains mismatched version "${m[0]}" (expected ${VERSION})`);
      }
    }
    if (!joined.includes(`v${VERSION}`)) {
      errors.push(`${locale}.json must mention current version v${VERSION}`);
    }
    if (joined.includes("\u2014")) {
      errors.push(`${locale}.json contains an em dash`);
    }
    for (const token of REQUIRED_CLI_TOKENS) {
      if (!joined.includes(token)) {
        errors.push(`${locale}.json is missing untranslated CLI/config token: ${token}`);
      }
    }
  }
}

function checkBuiltHtml(html, lang, fileLabel, errors) {
  const langAttr = html.match(/<html\b[^>]*\blang="([^"]+)"/i)?.[1];
  if (langAttr !== lang.html) {
    errors.push(`${fileLabel}: <html lang="${langAttr}"> != "${lang.html}"`);
  }

  for (const m of html.matchAll(/\bv(\d+\.\d+\.\d+)\b/g)) {
    if (m[1] !== VERSION) {
      errors.push(`${fileLabel}: contains mismatched version "${m[0]}" (expected v${VERSION})`);
    }
  }
  if (/(?<![v\d.])0\.6\.0\b/.test(html)) {
    errors.push(`${fileLabel}: contains outdated 0.6.0 reference`);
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
    const attrs = m[2];
    for (const attr of attrs.matchAll(/\b([a-zA-Z0-9:-]+)="([^"]*https?:\/\/[^"]*)"/gi)) {
      const attrName = attr[1].toLowerCase();
      const url = attr[2];
      const allowedAnchor = tag === "a" && attrName === "href" && (url === REPO_URL || url.startsWith(`${REPO_URL}/`));
      if (!allowedAnchor) {
        errors.push(`${fileLabel}: disallowed external URL on <${tag} ${attrName}="${url}">`);
      }
    }
  }

  for (const m of html.matchAll(/https?:\/\/[^\s"'<>)]+/gi)) {
    const url = m[0];
    if (url !== REPO_URL && !url.startsWith(`${REPO_URL}/`) && url !== `${REPO_URL}.git`) {
      errors.push(`${fileLabel}: unexpected external URL "${url}"`);
    }
  }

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

  const otherRoute = home(lang.other);
  if (!html.includes(`href="${otherRoute}"`)) {
    errors.push(`${fileLabel}: missing language link href="${otherRoute}"`);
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
      previewSection.match(/<ol\b[^>]*\bclass="[^"]*\bprogress\b[^"]*"[^>]*>([\s\S]*?)<\/ol>/i)?.[1] || "";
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

const ALLOWED_ASSET_NS_URLS = new Set(["http://www.w3.org/2000/svg"]);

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
} = {}) {
  const errors = [];

  checkRepoSync(repoRoot, errors);
  checkContent(contentDir, errors);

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
      const rel = lang.code === "zh" ? "index.html" : `${lang.code}/index.html`;
      const htmlPath = path.join(distDir, rel);
      if (!fs.existsSync(htmlPath)) {
        errors.push(`Missing built page: ${htmlPath}`);
        continue;
      }

      const html = fs.readFileSync(htmlPath, "utf8");
      checkBuiltHtml(html, lang, rel, errors);

      const pageAppVer = html.match(/<script\s+type="module"\s+src="\/app\.js\?v=([^"]+)"/)?.[1];
      if (appDemoImportVer && pageAppVer && appDemoImportVer !== pageAppVer) {
        errors.push(`${rel}: app.js ./demo.js?v=${appDemoImportVer} does not match page asset v=${pageAppVer}`);
      }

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
        budgetBytes,
      };

      if (totalBytes > budgetBytes) {
        errors.push(
          `${rel}: gzip-9 total ${totalBytes} B exceeds budget ${budgetBytes} B (HTML ${htmlBytes} + CSS ${cssBytes} + JS ${jsBytes})`
        );
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Site check failed with ${errors.length} issue(s):\n- ${errors.join("\n- ")}`);
  }

  return { ok: true, budgets };
}

function isMainModule() {
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isMainModule()) {
  const result = runChecks();
  console.log("All featctl site checks passed:");
  for (const lang of LANGS) {
    const b = result.budgets[lang.code];
    console.log(
      `  [${lang.code}] ${b.route} gzip-9: HTML ${b.htmlBytes} B + CSS ${b.cssBytes} B + JS ${b.jsBytes} B (app ${b.appBytes} B + demo ${b.demoBytes} B) = ${b.totalBytes} B / ${b.budgetBytes} B`
    );
  }
}
