import { LANGS, X_DEFAULT_LOCALE, getLang, home, ogImagePath } from "./langs.js";

export const DEFAULT_SITE_ORIGIN = "https://feat.xiaoxiaodong.ai";

export const OG_IMAGE_WIDTH = 1200;

export const OG_IMAGE_HEIGHT = 630;

const FAVICON_HREF =
  "data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27%23344cc1%27 stroke-width=%272.2%27 stroke-linecap=%27square%27%3E%3Cpath d=%27M8 3H3v18h5M16 3h5v18h-5M8 12h8M12 8v8%27/%3E%3C/svg%3E";

const THEME_BOOT_SCRIPT =
  'try{var t=localStorage.getItem("featctl-theme");if(t==="dark"||(!t&&matchMedia("(prefers-color-scheme:dark)").matches))document.documentElement.classList.add("dark")}catch{}';

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function normalizeSiteOrigin(rawOrigin = DEFAULT_SITE_ORIGIN) {
  if (typeof rawOrigin !== "string" || rawOrigin.trim().length === 0) {
    throw new RangeError(`Invalid site origin: ${String(rawOrigin)}`);
  }

  let parsed;
  try {
    parsed = new URL(rawOrigin.trim());
  } catch {
    throw new RangeError(`Invalid site origin URL: ${rawOrigin}`);
  }

  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");

  if (parsed.protocol !== "https:" && !isLocalHttp) {
    throw new RangeError(`Site origin must use https (or http on localhost/127.0.0.1): ${rawOrigin}`);
  }
  if (parsed.username || parsed.password) {
    throw new RangeError(`Site origin must not contain credentials: ${rawOrigin}`);
  }
  if (parsed.search || parsed.hash) {
    throw new RangeError(`Site origin must not contain query or hash: ${rawOrigin}`);
  }
  if (parsed.pathname !== "/") {
    throw new RangeError(`Site origin must not contain a path: ${rawOrigin}`);
  }

  return parsed.origin;
}

export function renderHead({
  copy,
  lang,
  assetVersion,
  origin = DEFAULT_SITE_ORIGIN,
  preview = false,
  isNotFound = false,
}) {
  const resolvedLang = typeof lang === "string" ? getLang(lang) : getLang(lang?.code);
  const siteOrigin = normalizeSiteOrigin(origin);
  const versionParam = encodeURIComponent(String(assetVersion || "1"));
  const title = isNotFound ? `${copy.notFound.title} · featctl` : copy.meta.title;

  const lines = [
    "<!doctype html>",
    `<html lang="${escapeHtml(resolvedLang.html)}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
  ];

  if (isNotFound) {
    lines.push('<meta name="robots" content="noindex, nofollow">');
  } else {
    const canonicalUrl = `${siteOrigin}${home(resolvedLang.code)}`;
    const ogImageUrl = `${siteOrigin}${ogImagePath(resolvedLang.code)}`;

    lines.push(`<meta name="description" content="${escapeHtml(copy.meta.description)}">`);
    if (preview) {
      lines.push('<meta name="robots" content="noindex, nofollow">');
    }
    lines.push(`<link rel="canonical" href="${escapeHtml(canonicalUrl)}">`);
    for (const alt of LANGS) {
      lines.push(
        `<link rel="alternate" hreflang="${escapeHtml(alt.html)}" href="${escapeHtml(`${siteOrigin}${home(alt.code)}`)}">`
      );
    }
    lines.push(
      `<link rel="alternate" hreflang="x-default" href="${escapeHtml(`${siteOrigin}${home(X_DEFAULT_LOCALE)}`)}">`
    );
    lines.push('<meta property="og:type" content="website">');
    lines.push('<meta property="og:site_name" content="featctl">');
    lines.push(`<meta property="og:title" content="${escapeHtml(copy.meta.title)}">`);
    lines.push(`<meta property="og:description" content="${escapeHtml(copy.meta.description)}">`);
    lines.push(`<meta property="og:url" content="${escapeHtml(canonicalUrl)}">`);
    lines.push(`<meta property="og:locale" content="${escapeHtml(resolvedLang.ogLocale)}">`);
    lines.push(`<meta property="og:image" content="${escapeHtml(ogImageUrl)}">`);
    lines.push('<meta property="og:image:type" content="image/png">');
    lines.push(`<meta property="og:image:width" content="${OG_IMAGE_WIDTH}">`);
    lines.push(`<meta property="og:image:height" content="${OG_IMAGE_HEIGHT}">`);
    lines.push(`<meta property="og:image:alt" content="${escapeHtml(copy.meta.title)}">`);
    lines.push('<meta name="twitter:card" content="summary_large_image">');
    lines.push(`<meta name="twitter:title" content="${escapeHtml(copy.meta.title)}">`);
    lines.push(`<meta name="twitter:description" content="${escapeHtml(copy.meta.description)}">`);
    lines.push(`<meta name="twitter:image" content="${escapeHtml(ogImageUrl)}">`);
    lines.push(`<meta name="twitter:image:alt" content="${escapeHtml(copy.meta.title)}">`);
  }

  lines.push(`<link rel="icon" type="image/svg+xml" href="${FAVICON_HREF}">`);
  lines.push(`<script>${THEME_BOOT_SCRIPT}</script>`);
  lines.push("<noscript><style>.js-only{display:none!important}</style></noscript>");
  lines.push(`<link rel="stylesheet" href="/site.css?v=${versionParam}">`);
  lines.push(`<link rel="modulepreload" href="/demo.js?v=${versionParam}">`);
  lines.push(`<script type="module" src="/app.js?v=${versionParam}"></script>`);
  lines.push("</head>");

  return lines.join("\n");
}
