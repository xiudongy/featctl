import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { formatAnnouncement } from "../src/app.js";
import { VERSION } from "../src/facts.js";
import {
  LANG_BY_CODE,
  LANGS,
  ROOT_LOCALE,
  SOURCE_LOCALE,
  X_DEFAULT_LOCALE,
  getLang,
  home,
  notFoundFile,
  ogImagePath,
  pageFile,
} from "../src/langs.js";
import { SITE_DIR } from "../scripts/build.mjs";
import { auditAllLocales, auditLocaleCopy } from "../scripts/l10n.mjs";

const CONTENT_DIR = path.join(SITE_DIR, "content");

function loadCopy(code) {
  return JSON.parse(fs.readFileSync(path.join(CONTENT_DIR, `${code}.json`), "utf8"));
}

const EN_COPY = loadCopy("en");

test("LANGS registry defines exact 10 locales, routes, tags, files, and x-default", () => {
  const expected = [
    {
      code: "zh",
      route: "/",
      html: "zh-CN",
      ogLocale: "zh_CN",
      pageFile: "index.html",
      notFoundFile: "404.html",
      ogImagePath: "/og/zh.png",
    },
    {
      code: "en",
      route: "/en/",
      html: "en",
      ogLocale: "en_US",
      pageFile: "en/index.html",
      notFoundFile: "en/404.html",
      ogImagePath: "/og/en.png",
    },
    {
      code: "zh-hant",
      route: "/zh-hant/",
      html: "zh-Hant",
      ogLocale: "zh_TW",
      pageFile: "zh-hant/index.html",
      notFoundFile: "zh-hant/404.html",
      ogImagePath: "/og/zh-hant.png",
    },
    {
      code: "ja",
      route: "/ja/",
      html: "ja",
      ogLocale: "ja_JP",
      pageFile: "ja/index.html",
      notFoundFile: "ja/404.html",
      ogImagePath: "/og/ja.png",
    },
    {
      code: "ko",
      route: "/ko/",
      html: "ko",
      ogLocale: "ko_KR",
      pageFile: "ko/index.html",
      notFoundFile: "ko/404.html",
      ogImagePath: "/og/ko.png",
    },
    {
      code: "de",
      route: "/de/",
      html: "de",
      ogLocale: "de_DE",
      pageFile: "de/index.html",
      notFoundFile: "de/404.html",
      ogImagePath: "/og/de.png",
    },
    {
      code: "fr",
      route: "/fr/",
      html: "fr",
      ogLocale: "fr_FR",
      pageFile: "fr/index.html",
      notFoundFile: "fr/404.html",
      ogImagePath: "/og/fr.png",
    },
    {
      code: "es",
      route: "/es/",
      html: "es",
      ogLocale: "es_ES",
      pageFile: "es/index.html",
      notFoundFile: "es/404.html",
      ogImagePath: "/og/es.png",
    },
    {
      code: "pt",
      route: "/pt/",
      html: "pt-BR",
      ogLocale: "pt_BR",
      pageFile: "pt/index.html",
      notFoundFile: "pt/404.html",
      ogImagePath: "/og/pt.png",
    },
    {
      code: "ru",
      route: "/ru/",
      html: "ru",
      ogLocale: "ru_RU",
      pageFile: "ru/index.html",
      notFoundFile: "ru/404.html",
      ogImagePath: "/og/ru.png",
    },
  ];

  assert.equal(LANGS.length, 10);
  assert.ok(Object.isFrozen(LANGS));
  assert.ok(Object.isFrozen(LANG_BY_CODE));
  assert.equal(ROOT_LOCALE, "zh");
  assert.equal(SOURCE_LOCALE, "en");
  assert.equal(X_DEFAULT_LOCALE, "en");
  assert.equal(home(X_DEFAULT_LOCALE), "/en/");

  const actual = LANGS.map((lang) => {
    assert.ok(Object.isFrozen(lang));
    assert.equal(getLang(lang.code), lang);
    assert.equal(LANG_BY_CODE[lang.code], lang);
    return {
      code: lang.code,
      route: home(lang.code),
      html: lang.html,
      ogLocale: lang.ogLocale,
      pageFile: pageFile(lang.code),
      notFoundFile: notFoundFile(lang.code),
      ogImagePath: ogImagePath(lang.code),
    };
  });
  assert.deepEqual(actual, expected);

  for (const bad of ["", "it", "zh-CN", "pt-BR", "__proto__", "toString", null, 123]) {
    assert.throws(() => getLang(bad), RangeError);
    assert.throws(() => home(bad), RangeError);
    assert.throws(() => pageFile(bad), RangeError);
    assert.throws(() => notFoundFile(bad), RangeError);
    assert.throws(() => ogImagePath(bad), RangeError);
  }
});

test("auditAllLocales passes cleanly across all 10 content files and reports missing files", () => {
  assert.deepEqual(auditAllLocales(CONTENT_DIR), []);
  assert.deepEqual(auditAllLocales(CONTENT_DIR, { only: ["ja", "ru"] }), []);

  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-l10n-empty-"));
  try {
    const missingSource = auditAllLocales(emptyDir);
    assert.ok(missingSource.some((err) => /Missing source locale file/.test(err)));

    fs.copyFileSync(path.join(CONTENT_DIR, "en.json"), path.join(emptyDir, "en.json"));
    const missingTargets = auditAllLocales(emptyDir, { only: ["de"] });
    assert.ok(missingTargets.some((err) => /Missing locale file: de\.json/.test(err)));
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test("auditLocaleCopy catches missing and extra JSON keys", () => {
  const frBase = loadCopy("fr");
  assert.deepEqual(auditLocaleCopy(EN_COPY, frBase, "fr"), []);

  const missingKey = structuredClone(frBase);
  delete missingKey.notFound.homeCta;
  const missingErrors = auditLocaleCopy(EN_COPY, missingKey, "fr");
  assert.ok(
    missingErrors.some((err) => /missing in fr: homeCta/.test(err)),
    `Expected missing key error, got: ${JSON.stringify(missingErrors)}`
  );

  const extraKey = structuredClone(frBase);
  extraKey.notFound.extraField = "Inattendu";
  const extraErrors = auditLocaleCopy(EN_COPY, extraKey, "fr");
  assert.ok(
    extraErrors.some((err) => /missing in en: extraField/.test(err)),
    `Expected extra key error, got: ${JSON.stringify(extraErrors)}`
  );
});

test("auditLocaleCopy catches translated CLI commands, flags, verdicts, and config filenames", () => {
  const frBase = loadCopy("fr");

  const mutatedVerdict = structuredClone(frBase);
  mutatedVerdict.faq.items.checker.a1 = mutatedVerdict.faq.items.checker.a1.replace(
    "request_changes",
    "demander_modifications"
  );
  const verdictErrors = auditLocaleCopy(EN_COPY, mutatedVerdict, "fr");
  assert.ok(
    verdictErrors.some((err) => err.includes("request_changes")),
    `Expected request_changes error, got: ${JSON.stringify(verdictErrors)}`
  );

  const mutatedPack = structuredClone(frBase);
  mutatedPack.faq.items.checker.a2 = mutatedPack.faq.items.checker.a2.replace("--pack", "--paquet");
  const packErrors = auditLocaleCopy(EN_COPY, mutatedPack, "fr");
  assert.ok(
    packErrors.some((err) => err.includes("--pack")),
    `Expected --pack error, got: ${JSON.stringify(packErrors)}`
  );

  const mutatedShip = structuredClone(frBase);
  mutatedShip.faq.items.checker.a1 = mutatedShip.faq.items.checker.a1.replace(
    "featctl ship",
    "featctl publier"
  );
  const shipErrors = auditLocaleCopy(EN_COPY, mutatedShip, "fr");
  assert.ok(
    shipErrors.some((err) => err.includes("featctl ship")),
    `Expected featctl ship error, got: ${JSON.stringify(shipErrors)}`
  );

  const mutatedConfig = structuredClone(frBase);
  mutatedConfig.setup.step2.preserveNote = mutatedConfig.setup.step2.preserveNote.replace(
    ".featctl.toml",
    ".configuration.toml"
  );
  const configErrors = auditLocaleCopy(EN_COPY, mutatedConfig, "fr");
  assert.ok(
    configErrors.some((err) => err.includes(".featctl.toml")),
    `Expected .featctl.toml error, got: ${JSON.stringify(configErrors)}`
  );
});

test("auditLocaleCopy catches untranslated English prose left verbatim in a non-English locale", () => {
  const frUntranslated = structuredClone(loadCopy("fr"));
  frUntranslated.hero.lead = EN_COPY.hero.lead;
  const errors = auditLocaleCopy(EN_COPY, frUntranslated, "fr");
  assert.ok(
    errors.some((err) => err.includes('fr.json "hero.lead"') && /untranslated/.test(err)),
    `Expected untranslated prose error, got: ${JSON.stringify(errors)}`
  );
});

test("auditLocaleCopy catches script leaks (Simplified in zh-hant, Han in de)", () => {
  const zhHantMutated = structuredClone(loadCopy("zh-hant"));
  assert.deepEqual(auditLocaleCopy(EN_COPY, zhHantMutated, "zh-hant"), []);
  zhHantMutated.hero.lead += " 验证";
  const simplifiedErrors = auditLocaleCopy(EN_COPY, zhHantMutated, "zh-hant");
  assert.ok(
    simplifiedErrors.some((err) => /Simplified-only/.test(err) && err.includes("hero.lead")),
    `Expected Simplified-only leak error, got: ${JSON.stringify(simplifiedErrors)}`
  );

  const deMutated = structuredClone(loadCopy("de"));
  assert.deepEqual(auditLocaleCopy(EN_COPY, deMutated, "de"), []);
  deMutated.hero.lead += " 测试";
  const hanErrors = auditLocaleCopy(EN_COPY, deMutated, "de");
  assert.ok(
    hanErrors.some((err) => /unexpected Han/.test(err) && err.includes("hero.lead")),
    `Expected Han leak error in de, got: ${JSON.stringify(hanErrors)}`
  );
});

test("auditLocaleCopy catches em dashes and mismatched semver (prefixed and bare)", () => {
  const deBase = loadCopy("de");

  const withEmDash = structuredClone(deBase);
  withEmDash.hero.lead = `${withEmDash.hero.lead} \u2014 Beispiel`;
  const dashErrors = auditLocaleCopy(EN_COPY, withEmDash, "de");
  assert.ok(
    dashErrors.some((err) => /em dash/.test(err)),
    `Expected em dash error, got: ${JSON.stringify(dashErrors)}`
  );

  const withOldPrefixed = structuredClone(deBase);
  withOldPrefixed.setup.step1.body = withOldPrefixed.setup.step1.body.replace(
    `v${VERSION}`,
    "v0.6.0"
  );
  const oldErrors = auditLocaleCopy(EN_COPY, withOldPrefixed, "de");
  assert.ok(
    oldErrors.some((err) => err.includes('mismatched version "v0.6.0"')),
    `Expected v0.6.0 error, got: ${JSON.stringify(oldErrors)}`
  );

  const withBareSemver = structuredClone(deBase);
  withBareSemver.setup.step1.body = `${withBareSemver.setup.step1.body} (0.9.0)`;
  const bareErrors = auditLocaleCopy(EN_COPY, withBareSemver, "de");
  assert.ok(
    bareErrors.some((err) => err.includes('mismatched version "0.9.0"')),
    `Expected bare 0.9.0 error, got: ${JSON.stringify(bareErrors)}`
  );
});

test("auditLocaleCopy enforces meta.title prefix/length and script-aware meta.description limits", () => {
  const esBase = loadCopy("es");

  const badPrefix = structuredClone(esBase);
  badPrefix.meta.title = "Antes de que la IA programe, acuerda la prueba";
  const prefixErrors = auditLocaleCopy(EN_COPY, badPrefix, "es");
  assert.ok(
    prefixErrors.some((err) => /meta\.title must start with "featctl · "/.test(err)),
    `Expected title prefix error, got: ${JSON.stringify(prefixErrors)}`
  );

  const longTitle = structuredClone(esBase);
  longTitle.meta.title = `featctl · ${"a".repeat(66)}`;
  assert.equal(longTitle.meta.title.length, 76);
  const longTitleErrors = auditLocaleCopy(EN_COPY, longTitle, "es");
  assert.ok(
    longTitleErrors.some((err) => /meta\.title length 76 exceeds 75/.test(err)),
    `Expected title length error, got: ${JSON.stringify(longTitleErrors)}`
  );

  const longJaDesc = structuredClone(loadCopy("ja"));
  longJaDesc.meta.description = "あ".repeat(91);
  const jaDescErrors = auditLocaleCopy(EN_COPY, longJaDesc, "ja");
  assert.ok(
    jaDescErrors.some((err) => /meta\.description length 91 exceeds 90/.test(err)),
    `Expected CJK description limit error for ja, got: ${JSON.stringify(jaDescErrors)}`
  );

  const longKoDesc = structuredClone(loadCopy("ko"));
  longKoDesc.meta.description = "가".repeat(91);
  const koDescErrors = auditLocaleCopy(EN_COPY, longKoDesc, "ko");
  assert.ok(
    koDescErrors.some((err) => /meta\.description length 91 exceeds 90/.test(err)),
    `Expected description limit error for ko, got: ${JSON.stringify(koDescErrors)}`
  );

  const longDeDesc = structuredClone(loadCopy("de"));
  longDeDesc.meta.description = "a".repeat(161);
  const deDescErrors = auditLocaleCopy(EN_COPY, longDeDesc, "de");
  assert.ok(
    deDescErrors.some((err) => /meta\.description length 161 exceeds 160/.test(err)),
    `Expected Latin description limit error for de, got: ${JSON.stringify(deDescErrors)}`
  );

  const longRuDesc = structuredClone(loadCopy("ru"));
  longRuDesc.meta.description = "а".repeat(161);
  const ruDescErrors = auditLocaleCopy(EN_COPY, longRuDesc, "ru");
  assert.ok(
    ruDescErrors.some((err) => /meta\.description length 161 exceeds 160/.test(err)),
    `Expected Cyrillic description limit error for ru, got: ${JSON.stringify(ruDescErrors)}`
  );
});

test("formatAnnouncement chooses locale punctuation, avoids duplicates, and trims blank segments", () => {
  for (const cjkLang of ["zh-CN", "zh-Hant", "ja"]) {
    assert.equal(
      formatAnnouncement(["01 / 06 提出需求", "加上开关", "2 项未完成"], cjkLang),
      "01 / 06 提出需求。加上开关。2 项未完成"
    );
  }

  for (const spacedLang of ["en", "ko", "de", "fr", "es", "pt-BR", "ru"]) {
    assert.equal(
      formatAnnouncement(["01 / 06 Step", "Check the count", "2 open"], spacedLang),
      "01 / 06 Step. Check the count. 2 open"
    );
  }

  assert.equal(
    formatAnnouncement(
      ["Finished.", "Watch out!", "Are you sure?", 'He said "ok."', "Done"],
      "en"
    ),
    'Finished. Watch out! Are you sure? He said "ok." Done'
  );

  assert.equal(
    formatAnnouncement(
      ["已完成。", "他說「完成了。」", "注意！", "真的嗎？", "0 項未完成"],
      "zh-Hant"
    ),
    "已完成。他說「完成了。」注意！真的嗎？0 項未完成"
  );

  assert.equal(
    formatAnnouncement(["  Step 1  ", "", "   ", null, undefined, "  2 open  "], "en"),
    "Step 1. 2 open"
  );

  assert.equal(
    formatAnnouncement(["  第一步  ", "   ", "", null, "  0 项未完成  "], "zh-CN"),
    "第一步。0 项未完成"
  );

  assert.equal(formatAnnouncement(["", "   ", null], "en"), "");
});

test("formatAnnouncement matches every LANGS entry separator and deduplicates trailing separators", () => {
  for (const lang of LANGS) {
    assert.ok(
      lang.separator === "。" || lang.separator === ".",
      `${lang.code}: unexpected separator ${JSON.stringify(lang.separator)}`
    );
    const joiner = lang.separator === "。" ? "" : " ";
    assert.equal(
      formatAnnouncement(["Part A", "Part B"], lang.html),
      `Part A${lang.separator}${joiner}Part B`,
      `${lang.code} (${lang.html}): expected separator "${lang.separator}" with joiner "${joiner}"`
    );
    assert.equal(
      formatAnnouncement([`Part A${lang.separator}`, "Part B"], lang.html),
      `Part A${lang.separator}${joiner}Part B`,
      `${lang.code} (${lang.html}): must deduplicate trailing separator "${lang.separator}"`
    );
  }
});
