import { DEMO_TASKS, createInitialState, remainingCount } from "./demo.js";
import {
  DEFAULT_FORGE,
  DEFAULT_RUNTIME,
  DOCS_URLS,
  INSTALL_COMMAND,
  REPO_URL,
  REQUIREMENTS,
  RUNTIME_BY_ID,
  RUNTIMES,
  VERSION,
  getRuntime,
  initCommand,
} from "./facts.js";
import { getLang, home } from "./langs.js";

const HOW_ORDER = Object.freeze(["designer", "builder", "checker"]);
const FAQ_ORDER = Object.freeze(["mock", "checker", "merge"]);

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function safeJson(value) {
  return JSON.stringify(value)
    .replaceAll("&", "\\u0026")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
}

function renderPreviewTasks(copy) {
  return DEMO_TASKS.map(({ id, defaultDone }) => {
    const label = escapeHtml(copy.preview.tasks[id]);
    const status = escapeHtml(defaultDone ? copy.preview.completedLabel : copy.preview.openLabel);
    const checkIcon = defaultDone
      ? '<svg width="14" height="14" aria-hidden="true"><use href="#check"/></svg>'
      : "";
    return `<li><div class="task${defaultDone ? " completed" : ""}"><span class="box" aria-hidden="true">${checkIcon}</span><span class="label">${label}</span><span class="sr">${status}</span></div></li>`;
  }).join("");
}

function renderHowCards(copy) {
  return HOW_ORDER.map((key) => {
    const card = copy.how.cards[key];
    return `<div><h3><span class="mono">${escapeHtml(card.eyebrow)}</span><span>${escapeHtml(card.title)}</span></h3><p>${escapeHtml(card.body)}</p><p class="example">${escapeHtml(card.example)}</p></div>`;
  }).join("");
}

function renderRuntimeButtons() {
  return RUNTIMES.map((runtime) => {
    const active = runtime.id === DEFAULT_RUNTIME;
    const cmd = initCommand(runtime.id, DEFAULT_FORGE);
    return `<button type="button" data-runtime="${escapeHtml(runtime.id)}" data-command="${escapeHtml(cmd)}" data-label="${escapeHtml(runtime.label)}" data-skill-dir="${escapeHtml(runtime.skillDir)}" aria-pressed="${active ? "true" : "false"}">${escapeHtml(runtime.label)}</button>`;
  }).join("");
}

function renderNoscriptRuntimes(copy) {
  const others = RUNTIMES.filter((runtime) => runtime.id !== DEFAULT_RUNTIME);
  const items = others
    .map((runtime) => {
      const cmd = initCommand(runtime.id, DEFAULT_FORGE);
      return `<li><strong>${escapeHtml(runtime.label)}</strong>: <code translate="no">${escapeHtml(cmd)}</code> (<code translate="no">${escapeHtml(runtime.skillDir)}</code>)</li>`;
    })
    .join("");
  return `<noscript><div class="noscriptRuntimes"><p class="small">${escapeHtml(copy.setup.step2.noscriptHeading)}</p><ul>${items}</ul></div></noscript>`;
}

function renderFaqItems(copy) {
  return FAQ_ORDER.map((key) => {
    const item = copy.faq.items[key];
    const paragraphs = Object.keys(item)
      .filter((k) => k !== "q")
      .sort()
      .map((k) => `<p>${escapeHtml(item[k])}</p>`)
      .join("");
    return `<details><summary>${escapeHtml(item.q)}</summary>${paragraphs}</details>`;
  }).join("");
}

export function renderPage(copy, langInput, assetVersion) {
  const lang = typeof langInput === "string" ? getLang(langInput) : getLang(langInput?.code);
  const otherLang = getLang(lang.other);
  const defaultRt = getRuntime(DEFAULT_RUNTIME);
  const defaultInit = initCommand(DEFAULT_RUNTIME, DEFAULT_FORGE);
  const docsUrl = DOCS_URLS[lang.code];
  const versionParam = encodeURIComponent(String(assetVersion || "1"));
  const initialRemaining = remainingCount(createInitialState());

  const worksWithValue = [
    RUNTIME_BY_ID.claude.label,
    RUNTIME_BY_ID.codex.label,
    RUNTIME_BY_ID.antigravity.label,
  ].join(" · ");
  const runsOnValue = [...REQUIREMENTS.os, `Python ${REQUIREMENTS.python}`].join(" · ");
  const footerMeta = `featctl v${VERSION} · ${REQUIREMENTS.license}`;

  return `<!doctype html>
<html lang="${escapeHtml(lang.html)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="${escapeHtml(copy.meta.description)}">
<title>${escapeHtml(copy.meta.title)}</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27%23344cc1%27 stroke-width=%272.2%27 stroke-linecap=%27square%27%3E%3Cpath d=%27M8 3H3v18h5M16 3h5v18h-5M8 12h8M12 8v8%27/%3E%3C/svg%3E">
<script>try{var t=localStorage.getItem("featctl-theme");if(t==="dark"||(!t&&matchMedia("(prefers-color-scheme:dark)").matches))document.documentElement.classList.add("dark")}catch{}</script>
<noscript><style>.js-only{display:none!important}</style></noscript>
<link rel="stylesheet" href="/site.css?v=${versionParam}">
<link rel="modulepreload" href="/demo.js?v=${versionParam}">
<script type="module" src="/app.js?v=${versionParam}"></script>
</head>
<body>
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
<defs>
 <symbol id="arrow" viewBox="0 0 24 24"><path d="M4 12h16m-7-7 7 7-7 7"/></symbol>
 <symbol id="again" viewBox="0 0 24 24"><path d="M3 11a9 9 0 1 1 2 7M3 4v7h7"/></symbol>
 <symbol id="copy" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="13" rx="1.4"/><path d="M15 5V3H4v13h1"/></symbol>
 <symbol id="check" viewBox="0 0 24 24"><path d="m5 12 5 5 9-10" stroke-width="2.3"/></symbol>
 <symbol id="list" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v5m8-5v5M3 10h18M8 15h3"/></symbol>
 <symbol id="sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/></symbol>
 <symbol id="moon" viewBox="0 0 24 24"><path d="M21 14A9.4 9.4 0 0 1 10 3a9.4 9.4 0 1 0 11 11Z"/></symbol>
 <symbol id="globe" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/></symbol>
 <symbol id="external" viewBox="0 0 24 24"><path d="M5 19 19 5M6 5h13v13"/></symbol>
</defs>
</svg>
<a href="#main-content" class="skip button">${escapeHtml(copy.skip)}</a>
<header class="band" id="top"><div class="wrap top">
 <a class="brand" href="#top"><svg viewBox="0 0 24 24" class="mark" aria-hidden="true"><path d="M8 3H3v18h5M16 3h5v18h-5M8 12h8M12 8v8"/></svg><span translate="no">featctl</span></a>
 <nav class="flex" aria-label="${escapeHtml(copy.nav.label)}"><a href="#preview">${escapeHtml(copy.nav.preview)}</a><a href="#how">${escapeHtml(copy.nav.how)}</a><a href="#setup">${escapeHtml(copy.nav.setup)}</a><a href="#faq">${escapeHtml(copy.nav.faq)}</a></nav>
 <div class="tools">
  <a href="#setup" class="mobileSetup ghost">${escapeHtml(copy.nav.mobileSetup)}</a>
  <a id="lang" class="ghost" href="${escapeHtml(home(otherLang.code))}" lang="${escapeHtml(otherLang.html)}" hreflang="${escapeHtml(otherLang.html)}" aria-label="${escapeHtml(copy.nav.langAria)}"><svg class="globe" width="17" height="17" aria-hidden="true"><use href="#globe"/></svg><span>${escapeHtml(otherLang.shortName)}</span></a>
  <button type="button" id="theme" class="ghost js-only" data-light-label="${escapeHtml(copy.nav.themeLight)}" data-dark-label="${escapeHtml(copy.nav.themeDark)}" data-switched-light="${escapeHtml(copy.nav.themeSwitchedLight)}" data-switched-dark="${escapeHtml(copy.nav.themeSwitchedDark)}" aria-label="${escapeHtml(copy.nav.themeDark)}" title="${escapeHtml(copy.nav.themeDark)}" aria-pressed="false"><svg width="18" height="18" aria-hidden="true"><use href="#moon"/></svg></button>
  <a class="button" href="${escapeHtml(REPO_URL)}" target="_blank" rel="noopener noreferrer">${escapeHtml(copy.nav.github)}</a>
 </div>
</div></header>
<main id="main-content" tabindex="-1">
 <div class="band"><div class="wrap hero">
  <div class="intro">
   <p class="eyebrow" translate="no">featctl v${escapeHtml(VERSION)}</p>
   <h1><span>${escapeHtml(copy.hero.titleLine1)}</span><span>${escapeHtml(copy.hero.titleLine2)}</span></h1>
   <p class="lead">${escapeHtml(copy.hero.lead)}</p>
   <div class="flex"><a href="#setup" class="button"><span>${escapeHtml(copy.hero.installCta)}</span><svg width="16" height="16" aria-hidden="true" style="transform:rotate(90deg)"><use href="#arrow"/></svg></a><a class="link" id="docs" href="${escapeHtml(docsUrl)}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(copy.hero.docsCta)}</span><svg width="15" height="15" aria-hidden="true"><use href="#external"/></svg></a></div>
  </div>
  <section id="preview" class="lab" tabindex="-1" aria-labelledby="previewTitle" data-state="active">
   <div class="labTop flex between"><h2 id="previewTitle" class="small">${escapeHtml(copy.preview.title)}</h2><span id="previewBadge" class="mono badge" translate="no">v${escapeHtml(VERSION)}</span></div>
   <ol class="progress" aria-hidden="true"><li class="on"></li><li></li><li></li><li></li><li></li><li></li></ol>
   <div class="canvas">
    <div class="board">
     <div class="listHead flex between"><h3><svg width="20" height="20" aria-hidden="true"><use href="#list"/></svg><span>${escapeHtml(copy.preview.listTitle)}</span></h3><span id="counter" class="count">${escapeHtml(`${initialRemaining}${copy.preview.counterSuffix}`)}</span></div>
     <ul class="tasks" id="tasks">${renderPreviewTasks(copy)}</ul>
     <noscript><div class="filt filtRule"><span class="ruleTag mono">${escapeHtml(copy.preview.ruleLabel)}</span><span class="ruleText">${escapeHtml(copy.preview.ruleText)}</span></div></noscript>
    </div>
   </div>
   <div class="prompt">
    <h3 class="stage"><span class="mono" id="num">01 / 06</span><span id="step">${escapeHtml(copy.preview.phases.request.title)}</span></h3>
    <p id="explain">${escapeHtml(copy.preview.phases.request.explain)}</p>
    <div class="flex" id="demoActions"><a class="button primary" id="demoCtaLink" href="#setup"><span>${escapeHtml(copy.preview.noscriptCta)}</span><svg width="17" height="17" aria-hidden="true"><use href="#arrow"/></svg></a><span class="small" id="note">${escapeHtml(copy.preview.noscriptNote)}</span></div>
   </div>
  </section>
 </div></div>
 <div class="band"><div class="wrap facts">
  <div><span class="small">${escapeHtml(copy.factsBar.worksWithLabel)}</span><div translate="no">${escapeHtml(worksWithValue)}</div></div>
  <div><span class="small">${escapeHtml(copy.factsBar.runsOnLabel)}</span><div translate="no">${escapeHtml(runsOnValue)}</div></div>
  <div><span class="small">${escapeHtml(copy.factsBar.openSourceLabel)}</span><div>${escapeHtml(copy.factsBar.openSourceValue)}</div></div>
 </div></div>
 <section class="band" id="how"><div class="wrap">
  <div class="secHead"><h2>${escapeHtml(copy.how.title)}</h2><p>${escapeHtml(copy.how.lead)}</p></div>
  <div class="cards">${renderHowCards(copy)}</div>
 </div></section>
 <section class="band" id="setup" data-copy-label="${escapeHtml(copy.setup.copy)}" data-copied-label="${escapeHtml(copy.setup.copied)}" data-copy-manual-label="${escapeHtml(copy.setup.copyManual)}"><div class="wrap">
  <div class="secHead"><h2>${escapeHtml(copy.setup.title)}</h2><p>${escapeHtml(copy.setup.lead)}</p></div>
  <div class="setup">
   <div>
    <h3><span class="mono">01</span><span>${escapeHtml(copy.setup.step1.title)}</span></h3>
    <p>${escapeHtml(copy.setup.step1.body)}</p>
    <div class="block"><div class="bar flex between"><span class="mono">bash</span><button type="button" class="copy ghost js-only" data-copy="install" data-default-aria="${escapeHtml(copy.setup.step1.copyAria)}" aria-label="${escapeHtml(copy.setup.step1.copyAria)}"><svg width="15" height="15" aria-hidden="true"><use href="#copy"/></svg><span>${escapeHtml(copy.setup.copy)}</span></button></div><pre><code id="install" translate="no">${escapeHtml(INSTALL_COMMAND)}</code></pre></div>
   </div>
   <div>
    <h3><span class="mono">02</span><span>${escapeHtml(copy.setup.step2.title)}</span></h3>
    <div class="pick js-only" role="group" id="runtimes" aria-label="${escapeHtml(copy.setup.step2.runtimeGroupLabel)}">${renderRuntimeButtons()}</div>
    <div class="block"><div class="bar flex between"><span class="mono">bash</span><button type="button" class="copy ghost js-only" data-copy="init" data-default-aria="${escapeHtml(copy.setup.step2.copyAria)}" aria-label="${escapeHtml(copy.setup.step2.copyAria)}"><svg width="15" height="15" aria-hidden="true"><use href="#copy"/></svg><span>${escapeHtml(copy.setup.copy)}</span></button></div><pre><code id="init" translate="no">${escapeHtml(defaultInit)}</code></pre></div>
    <p class="small skillLine"><span>${escapeHtml(copy.setup.step2.skillPathLabel)}</span> <code id="skillDir" translate="no">${escapeHtml(defaultRt.skillDir)}</code></p>
    <p class="small">${escapeHtml(copy.setup.step2.preserveNote)}</p>
    ${renderNoscriptRuntimes(copy)}
   </div>
   <div class="last">
    <div>
     <h3><span class="mono">03</span><span>${escapeHtml(copy.setup.step3.title)}</span></h3>
     <p>${escapeHtml(copy.setup.step3.body)}</p>
    </div>
    <div class="block"><div class="bar flex between"><span class="mono" id="agent" translate="no">${escapeHtml(defaultRt.label)}</span><button type="button" class="copy ghost js-only" data-copy="ask" data-default-aria="${escapeHtml(copy.setup.step3.copyAria)}" aria-label="${escapeHtml(copy.setup.step3.copyAria)}"><svg width="15" height="15" aria-hidden="true"><use href="#copy"/></svg><span>${escapeHtml(copy.setup.copy)}</span></button></div><pre><code id="ask">${escapeHtml(copy.setup.step3.prompt)}</code></pre></div>
   </div>
  </div>
 </div></section>
 <section class="band" id="faq"><div class="wrap">
  <div class="secHead"><h2>${escapeHtml(copy.faq.title)}</h2><p>${escapeHtml(copy.faq.lead)}</p></div>
  ${renderFaqItems(copy)}
 </div></section>
</main>
<footer class="band"><div class="wrap flex between foot"><span class="mono" translate="no">${escapeHtml(footerMeta)}</span><a href="${escapeHtml(REPO_URL)}" target="_blank" rel="noopener noreferrer">${escapeHtml(copy.footer.source)}</a><a href="#top" class="link">${escapeHtml(copy.footer.top)}</a></div></footer>
<div id="live" role="status" aria-live="polite" class="sr"></div>
<noscript><div class="noscriptBar"><div class="wrap"><p class="small">${escapeHtml(copy.noscriptNotice)}</p></div></div></noscript>
<script type="application/json" id="demo-copy">${safeJson(copy.preview)}</script>
</body>
</html>
`;
}
