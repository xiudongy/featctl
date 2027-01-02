export const LANGS = Object.freeze([
  Object.freeze({ code: "zh", name: "简体中文", shortName: "简中", html: "zh-CN", other: "en" }),
  Object.freeze({ code: "en", name: "English", shortName: "English", html: "en", other: "zh" }),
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
  return lang.code === "zh" ? "/" : `/${lang.code}/`;
}
