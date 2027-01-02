export const ROOT_LOCALE = "zh";

export const SOURCE_LOCALE = "en";

export const X_DEFAULT_LOCALE = "en";

export const LANGS = Object.freeze([
  Object.freeze({
    code: "zh",
    name: "简体中文",
    shortName: "简中",
    html: "zh-CN",
    ogLocale: "zh_CN",
    docs: "zh",
    separator: "。",
    script: "cjk",
  }),
  Object.freeze({
    code: "en",
    name: "English",
    shortName: "EN",
    html: "en",
    ogLocale: "en_US",
    docs: "en",
    separator: ".",
    script: "latin",
  }),
  Object.freeze({
    code: "zh-hant",
    name: "繁體中文",
    shortName: "繁中",
    html: "zh-Hant",
    ogLocale: "zh_TW",
    docs: "zh",
    separator: "。",
    script: "cjk",
  }),
  Object.freeze({
    code: "ja",
    name: "日本語",
    shortName: "日本語",
    html: "ja",
    ogLocale: "ja_JP",
    docs: "en",
    separator: "。",
    script: "cjk",
  }),
  Object.freeze({
    code: "ko",
    name: "한국어",
    shortName: "한국어",
    html: "ko",
    ogLocale: "ko_KR",
    docs: "en",
    separator: ".",
    script: "hangul",
  }),
  Object.freeze({
    code: "de",
    name: "Deutsch",
    shortName: "DE",
    html: "de",
    ogLocale: "de_DE",
    docs: "en",
    separator: ".",
    script: "latin",
  }),
  Object.freeze({
    code: "fr",
    name: "Français",
    shortName: "FR",
    html: "fr",
    ogLocale: "fr_FR",
    docs: "en",
    separator: ".",
    script: "latin",
  }),
  Object.freeze({
    code: "es",
    name: "Español",
    shortName: "ES",
    html: "es",
    ogLocale: "es_ES",
    docs: "en",
    separator: ".",
    script: "latin",
  }),
  Object.freeze({
    code: "pt",
    name: "Português (BR)",
    shortName: "PT",
    html: "pt-BR",
    ogLocale: "pt_BR",
    docs: "en",
    separator: ".",
    script: "latin",
  }),
  Object.freeze({
    code: "ru",
    name: "Русский",
    shortName: "RU",
    html: "ru",
    ogLocale: "ru_RU",
    docs: "en",
    separator: ".",
    script: "cyrillic",
  }),
]);

export const LANG_BY_CODE = Object.freeze(
  Object.fromEntries(LANGS.map((lang) => [lang.code, lang]))
);

export function getLang(code) {
  if (typeof code !== "string" || !Object.hasOwn(LANG_BY_CODE, code)) {
    throw new RangeError(`Unknown language: ${String(code)}`);
  }
  return LANG_BY_CODE[code];
}

export function home(code) {
  const lang = getLang(code);
  return lang.code === ROOT_LOCALE ? "/" : `/${lang.code}/`;
}

export function pageFile(code) {
  const lang = getLang(code);
  return lang.code === ROOT_LOCALE ? "index.html" : `${lang.code}/index.html`;
}

export function notFoundFile(code) {
  const lang = getLang(code);
  return lang.code === ROOT_LOCALE ? "404.html" : `${lang.code}/404.html`;
}

export function ogImagePath(code) {
  return `/og/${getLang(code).code}.png`;
}
