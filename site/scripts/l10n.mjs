import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { VERSION } from "../src/facts.js";
import { LANGS, SOURCE_LOCALE, getLang } from "../src/langs.js";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONTENT_DIR = path.resolve(SCRIPT_DIR, "..", "content");

export const REQUIRED_CLI_TOKENS = Object.freeze([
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

export const SAME_AS_EN_ALLOWED_KEYS = new Set([
  "nav.github",
  "preview.phases.checkA.note",
  "how.cards.designer.eyebrow",
  "how.cards.builder.eyebrow",
  "how.cards.checker.eyebrow",
]);

const SIMPLIFIED_ONLY_RE = /[们这对时说会过还发验证审码写个试检错开关应该谁门项确预览归复断认动进选为体页]/gu;
const HAN_RE = /\p{Script=Han}/u;
const KANA_RE = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL_RE = /\p{Script=Hangul}/u;
const CYRILLIC_RE = /\p{Script=Cyrillic}/u;

const PROTECTED_PATTERNS = Object.freeze([
  /(?<![\p{Script=Latin}0-9_])featctl preview TASK-7 --stage design --approve(?![\p{Script=Latin}0-9_-])/gu,
  /(?<![\p{Script=Latin}0-9_])featctl check TASK-7 --pack(?![\p{Script=Latin}0-9_-])/gu,
  /(?<![\p{Script=Latin}0-9_])featctl bundle TASK-7 --explain(?![\p{Script=Latin}0-9_-])/gu,
  /(?<![\p{Script=Latin}0-9_])featctl ship TASK-7 --dry-run(?![\p{Script=Latin}0-9_-])/gu,
  /(?<![\p{Script=Latin}0-9_])featctl init(?![\p{Script=Latin}0-9_-])/gu,
  /(?<![\p{Script=Latin}0-9_])featctl ship(?![\p{Script=Latin}0-9_-])/gu,
  /\/featctl TASK-7(?![\p{Script=Latin}0-9_-])/gu,
  /(?<![\p{Script=Latin}0-9_])Python 3\.12\+/gu,
  /(?<![\p{Script=Latin}0-9_])Tier 2(?![\p{Script=Latin}0-9_])/gu,
  /(?<![A-Za-z0-9_-])--[a-z][a-z0-9-]*/g,
  /\[[a-z_]+\]\.[a-z_]+/g,
  /(?<![\p{Script=Latin}0-9_])forge\.(?:provider|auto_merge)(?![\p{Script=Latin}0-9_])/gu,
  /(?<![\p{Script=Latin}0-9_])(?:protected_invariant_paths|request_changes|ready_to_ship)(?![\p{Script=Latin}0-9_])/gu,
  /(?<![A-Za-z0-9_-])(?:\.featctl\.toml|outcome\.md|design-mock\.html)(?![A-Za-z0-9_-])/g,
  /(?<![\w.])v\d+\.\d+\.\d+(?![\d.])/g,
  /(?<![\p{Script=Latin}0-9_/-])(?:featctl|blockers|macOS|Linux|MIT|GitHub|gh|glab|uv|Git|Bash|HEAD)(?![\p{Script=Latin}0-9_-])/gu,
]);

const CJK_DESC_LOCALES = new Set(["zh", "zh-hant", "ja", "ko"]);
const HAN_ALLOWED_LOCALES = new Set(["zh", "zh-hant", "ja"]);
const KEY_PROSE_FIELDS = Object.freeze(["meta.title", "meta.description", "hero.lead", "notFound.title"]);

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectLeafEntries(obj, prefix = "", out = new Map()) {
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      out.set(fullKey, value);
    } else if (isPlainObject(value)) {
      collectLeafEntries(value, fullKey, out);
    }
  }
  return out;
}

export function validateLocaleParity(en, target, prefix = "", targetLabel = "zh") {
  if (!isPlainObject(en) || !isPlainObject(target)) {
    throw new Error(`Content at "${prefix || "<root>"}" must be plain objects in both locales.`);
  }

  const enKeys = Object.keys(en).sort();
  const targetKeys = Object.keys(target).sort();
  const missingInTarget = enKeys.filter((k) => !Object.hasOwn(target, k));
  const missingInEn = targetKeys.filter((k) => !Object.hasOwn(en, k));

  if (missingInTarget.length > 0 || missingInEn.length > 0) {
    const scope = prefix || "<root>";
    const parts = [];
    if (missingInTarget.length > 0) parts.push(`missing in ${targetLabel}: ${missingInTarget.join(", ")}`);
    if (missingInEn.length > 0) parts.push(`missing in en: ${missingInEn.join(", ")}`);
    throw new Error(`Content key mismatch at "${scope}": ${parts.join("; ")}`);
  }

  for (const key of enKeys) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    const enVal = en[key];
    const targetVal = target[key];

    if (isPlainObject(enVal) || isPlainObject(targetVal)) {
      if (!isPlainObject(enVal) || !isPlainObject(targetVal)) {
        throw new Error(`Content type mismatch at "${fullKey}": expected object in both locales.`);
      }
      validateLocaleParity(enVal, targetVal, fullKey, targetLabel);
      continue;
    }

    if (typeof enVal !== "string" || enVal.trim().length === 0) {
      throw new Error(`Content leaf "${fullKey}" in en.json must be a non-empty string.`);
    }
    if (typeof targetVal !== "string" || targetVal.trim().length === 0) {
      throw new Error(`Content leaf "${fullKey}" in ${targetLabel}.json must be a non-empty string.`);
    }
  }
}

export function extractProtectedTokens(text) {
  const source = String(text || "");
  const tokens = new Set();
  for (const pattern of PROTECTED_PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      tokens.add(match[0]);
    }
  }
  return [...tokens].sort();
}

function checkScriptRules(code, targetLeaves, errors) {
  if (!HAN_ALLOWED_LOCALES.has(code)) {
    for (const [key, value] of targetLeaves.entries()) {
      if (HAN_RE.test(value)) {
        errors.push(`${code}.json "${key}" contains unexpected Han character(s)`);
      }
    }
  }

  if (code === "zh-hant") {
    for (const [key, value] of targetLeaves.entries()) {
      const found = [...new Set([...value.matchAll(SIMPLIFIED_ONLY_RE)].map((m) => m[0]))];
      if (found.length > 0) {
        errors.push(`${code}.json "${key}" contains Simplified-only character(s): ${found.join("")}`);
      }
    }
  }

  let requiredScriptRe = null;
  let scriptName = "";
  if (code === "zh" || code === "zh-hant") {
    requiredScriptRe = HAN_RE;
    scriptName = "Han";
  } else if (code === "ja") {
    requiredScriptRe = KANA_RE;
    scriptName = "Hiragana/Katakana";
  } else if (code === "ko") {
    requiredScriptRe = HANGUL_RE;
    scriptName = "Hangul";
  } else if (code === "ru") {
    requiredScriptRe = CYRILLIC_RE;
    scriptName = "Cyrillic";
  }

  if (requiredScriptRe) {
    for (const [key, value] of targetLeaves.entries()) {
      if (SAME_AS_EN_ALLOWED_KEYS.has(key)) continue;
      if ((value.length >= 20 || KEY_PROSE_FIELDS.includes(key)) && !requiredScriptRe.test(value)) {
        errors.push(`${code}.json "${key}" must contain ${scriptName} script`);
      }
    }
  }
}

export function auditLocaleCopy(enCopy, targetCopy, langInput) {
  const lang = typeof langInput === "string" ? getLang(langInput) : getLang(langInput?.code);
  const code = lang.code;
  const errors = [];

  try {
    validateLocaleParity(enCopy, targetCopy, "", code);
  } catch (err) {
    errors.push(err.message);
    return errors;
  }

  const enLeaves = collectLeafEntries(enCopy);
  const targetLeaves = collectLeafEntries(targetCopy);
  const joined = [...targetLeaves.values()].join("\n");

  for (const token of REQUIRED_CLI_TOKENS) {
    if (!joined.includes(token)) {
      errors.push(`${code}.json is missing untranslated CLI/config token: ${token}`);
    }
  }

  for (const [key, enVal] of enLeaves.entries()) {
    const targetVal = targetLeaves.get(key) || "";
    const enTokens = extractProtectedTokens(enVal);
    if (enTokens.length > 0) {
      const targetTokenSet = new Set(extractProtectedTokens(targetVal));
      for (const token of enTokens) {
        if (!targetTokenSet.has(token)) {
          errors.push(`${code}.json "${key}" is missing protected token "${token}"`);
        }
      }
    }

    if (code !== SOURCE_LOCALE) {
      const trimmedTarget = targetVal.trim();
      if (
        trimmedTarget.length > 4 &&
        trimmedTarget === enVal.trim() &&
        !SAME_AS_EN_ALLOWED_KEYS.has(key)
      ) {
        errors.push(`${code}.json "${key}" is identical to en.json (untranslated)`);
      }
    }
  }

  for (const match of joined.matchAll(/(?<![\w.])v?(\d+\.\d+\.\d+)(?![\d.])/g)) {
    if (match[1] !== VERSION) {
      errors.push(`${code}.json contains mismatched version "${match[0]}" (expected ${VERSION})`);
    }
  }
  if (!joined.includes(`v${VERSION}`)) {
    errors.push(`${code}.json must mention current version v${VERSION}`);
  }
  if (joined.includes("\u2014")) {
    errors.push(`${code}.json contains an em dash`);
  }

  const metaTitle = targetCopy.meta?.title || "";
  if (!metaTitle.startsWith("featctl · ")) {
    errors.push(`${code}.json meta.title must start with "featctl · "`);
  }
  if (metaTitle.length > 75) {
    errors.push(`${code}.json meta.title length ${metaTitle.length} exceeds 75`);
  }

  const metaDesc = targetCopy.meta?.description || "";
  const maxDesc = CJK_DESC_LOCALES.has(code) ? 90 : 160;
  if (metaDesc.length > maxDesc) {
    errors.push(`${code}.json meta.description length ${metaDesc.length} exceeds ${maxDesc}`);
  }

  checkScriptRules(code, targetLeaves, errors);

  return errors;
}

export function auditAllLocales(contentDir = DEFAULT_CONTENT_DIR, { only = [] } = {}) {
  const errors = [];
  const enPath = path.join(contentDir, `${SOURCE_LOCALE}.json`);
  if (!fs.existsSync(enPath)) {
    errors.push(`Missing source locale file: ${enPath}`);
    return errors;
  }

  let enCopy;
  try {
    enCopy = JSON.parse(fs.readFileSync(enPath, "utf8"));
  } catch (err) {
    errors.push(`Failed to parse ${SOURCE_LOCALE}.json: ${err.message}`);
    return errors;
  }

  const selected = [];
  const seen = new Set();
  const pushLang = (lang) => {
    if (!seen.has(lang.code)) {
      seen.add(lang.code);
      selected.push(lang);
    }
  };

  pushLang(getLang(SOURCE_LOCALE));
  if (only.length > 0) {
    for (const code of only) {
      pushLang(getLang(code));
    }
  } else {
    for (const lang of LANGS) {
      pushLang(lang);
    }
  }

  for (const lang of selected) {
    const localePath = path.join(contentDir, `${lang.code}.json`);
    if (!fs.existsSync(localePath)) {
      errors.push(`Missing locale file: ${lang.code}.json`);
      continue;
    }
    let copy;
    try {
      copy = JSON.parse(fs.readFileSync(localePath, "utf8"));
    } catch (err) {
      errors.push(`Failed to parse ${lang.code}.json: ${err.message}`);
      continue;
    }
    errors.push(...auditLocaleCopy(enCopy, copy, lang));
  }

  return errors;
}

function isMainModule() {
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isMainModule()) {
  const only = process.argv.slice(2);
  const errors = auditAllLocales(DEFAULT_CONTENT_DIR, { only });
  if (errors.length > 0) {
    console.error(`l10n audit failed with ${errors.length} issue(s):\n- ${errors.join("\n- ")}`);
    process.exitCode = 1;
  } else {
    const label = only.length > 0 ? [SOURCE_LOCALE, ...only.filter((c) => c !== SOURCE_LOCALE)].join(", ") : LANGS.map((l) => l.code).join(", ");
    console.log(`l10n audit passed: ${label}`);
  }
}
