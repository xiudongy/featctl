import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { initApp } from "../src/app.js";
import { LANGS, getLang, home } from "../src/langs.js";
import { renderPage } from "../src/template.js";
import { SITE_DIR } from "../scripts/build.mjs";

const COPIES = Object.fromEntries(
  LANGS.map((lang) => [
    lang.code,
    JSON.parse(fs.readFileSync(path.join(SITE_DIR, "content", `${lang.code}.json`), "utf8")),
  ])
);

function extractDemoCopyJson(locale) {
  const html = renderPage(COPIES[locale], locale, "testver1");
  const match = html.match(/<script\s+type="application\/json"\s+id="demo-copy">([\s\S]*?)<\/script>/);
  assert.ok(match, `rendered ${locale} HTML must include #demo-copy script`);
  return match[1];
}

function camelDataKey(attr) {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function matchesSimpleSelector(node, sel) {
  let rem = sel;
  const tagMatch = rem.match(/^[a-zA-Z0-9-]+/);
  if (tagMatch) {
    if (node.tagName !== tagMatch[0].toLowerCase()) return false;
    rem = rem.slice(tagMatch[0].length);
  }
  for (const idMatch of rem.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
    if (node.id !== idMatch[1]) return false;
  }
  for (const clsMatch of rem.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!node.classList.contains(clsMatch[1])) return false;
  }
  for (const attrMatch of rem.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
    const val = node.getAttribute(attrMatch[1]);
    if (val === null) return false;
    if (attrMatch[2] !== undefined && val !== attrMatch[2]) return false;
  }
  return true;
}

function matchesSelector(node, selector) {
  const parts = selector.trim().split(/\s+/);
  if (parts.length > 1) {
    const tail = parts[parts.length - 1];
    if (!matchesSimpleSelector(node, tail)) return false;
    let cur = node.parentNode;
    let idx = parts.length - 2;
    while (cur && idx >= 0) {
      if (matchesSimpleSelector(cur, parts[idx])) idx -= 1;
      cur = cur.parentNode;
    }
    return idx < 0;
  }
  return matchesSimpleSelector(node, selector);
}

function createFakeDom(docRef) {
  function makeNode(tagName, { id = "", className = "", attrs = {}, text = "", ns = null } = {}) {
    const attrMap = new Map();
    const classes = new Set(className ? className.split(/\s+/).filter(Boolean) : []);
    const listeners = new Map();
    const children = [];
    const dataset = {};

    const node = {
      tagName: tagName.toLowerCase(),
      namespaceURI: ns,
      parentNode: null,
      children,
      dataset,
      title: "",
      hidden: false,
      open: false,
      focused: false,
      lastFocusOptions: null,
      get id() {
        return attrMap.get("id") || "";
      },
      set id(val) {
        attrMap.set("id", String(val));
      },
      get className() {
        return [...classes].join(" ");
      },
      set className(val) {
        classes.clear();
        for (const c of String(val).split(/\s+/).filter(Boolean)) classes.add(c);
      },
      get firstChild() {
        return children[0] || null;
      },
      get textContent() {
        if (children.length === 0) return node._text;
        return children.map((c) => c.textContent).join("");
      },
      set textContent(val) {
        children.length = 0;
        node._text = String(val);
      },
      _text: text,
      set innerHTML(_val) {
        throw new Error("innerHTML must never be used in app.js");
      },
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          if (force === undefined) {
            if (classes.has(c)) {
              classes.delete(c);
              return false;
            }
            classes.add(c);
            return true;
          }
          if (force) classes.add(c);
          else classes.delete(c);
          return Boolean(force);
        },
      },
      setAttribute: (k, v) => {
        const str = String(v);
        attrMap.set(k, str);
        if (k === "class") {
          node.className = str;
        } else if (k.startsWith("data-")) {
          dataset[camelDataKey(k)] = str;
        }
      },
      getAttribute: (k) => {
        if (k === "class") return node.className;
        if (k.startsWith("data-")) {
          const dk = camelDataKey(k);
          if (Object.hasOwn(dataset, dk)) return String(dataset[dk]);
        }
        return attrMap.has(k) ? attrMap.get(k) : null;
      },
      appendChild: (child) => {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        children.push(child);
        return child;
      },
      insertBefore: (child, ref) => {
        if (child.parentNode) child.parentNode.removeChild(child);
        const idx = ref ? children.indexOf(ref) : -1;
        child.parentNode = node;
        if (idx === -1) children.push(child);
        else children.splice(idx, 0, child);
        return child;
      },
      replaceChild: (nextChild, oldChild) => {
        const idx = children.indexOf(oldChild);
        assert.notEqual(idx, -1, "replaceChild target not found");
        if (nextChild.parentNode) nextChild.parentNode.removeChild(nextChild);
        oldChild.parentNode = null;
        nextChild.parentNode = node;
        children[idx] = nextChild;
        return oldChild;
      },
      removeChild: (child) => {
        const idx = children.indexOf(child);
        if (idx !== -1) {
          children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      addEventListener: (type, fn) => {
        const list = listeners.get(type) || [];
        list.push(fn);
        listeners.set(type, list);
      },
      dispatch: async (type, event = {}) => {
        let defaultPrevented = false;
        const evt = {
          target: node,
          preventDefault() {
            defaultPrevented = true;
          },
          get defaultPrevented() {
            return defaultPrevented;
          },
          ...event,
        };
        let cur = node;
        while (cur) {
          for (const fn of cur._listeners.get(type) || []) {
            await fn(evt);
          }
          cur = cur.parentNode;
        }
        for (const fn of docRef.docListeners.get(type) || []) {
          await fn(evt);
        }
        return evt;
      },
      _listeners: listeners,
      closest: (sel) => {
        let cur = node;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      contains: (target) => {
        let cur = target;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      querySelectorAll: (sel) => {
        const found = [];
        const walk = (parent) => {
          for (const child of parent.children) {
            if (matchesSelector(child, sel)) found.push(child);
            walk(child);
          }
        };
        walk(node);
        return found;
      },
      querySelector: (sel) => node.querySelectorAll(sel)[0] || null,
      focus: (opts) => {
        node.focused = true;
        node.lastFocusOptions = opts || null;
        docRef.activeElement = node;
        docRef.focusLog.push({ node, opts: opts || null });
      },
      scrollIntoView: () => {},
    };

    if (id) node.id = id;
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
    return node;
  }

  return { makeNode };
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function mountLocaleApp({
  locale = "zh",
  sessionStorage = createMemoryStorage(),
  localStorage = createMemoryStorage(),
  throwSessionStorage = false,
  location = null,
  navigator = {},
} = {}) {
  const langMeta = getLang(locale);
  const docRef = { activeElement: null, focusLog: [], docListeners: new Map() };
  const { makeNode } = createFakeDom(docRef);

  const root = makeNode("html", { attrs: { lang: langMeta.html } });
  const body = makeNode("body");
  root.appendChild(body);

  const langMenu = makeNode("details", { id: "langMenu", className: "langMenu" });
  const langSummary = makeNode("summary", { className: "ghost", text: langMeta.shortName });
  const langList = makeNode("ul", { className: "langList" });
  const langLinks = {};
  for (const entry of LANGS) {
    const li = makeNode("li");
    const attrs = {
      "data-lang-link": entry.code,
      href: home(entry.code),
      lang: entry.html,
      hreflang: entry.html,
    };
    if (entry.code === locale) {
      attrs["aria-current"] = "page";
    }
    const a = makeNode("a", { className: "langOption", attrs, text: entry.name });
    langLinks[entry.code] = a;
    li.appendChild(a);
    langList.appendChild(li);
  }
  langMenu.appendChild(langSummary);
  langMenu.appendChild(langList);

  const preview = makeNode("section", {
    id: "preview",
    className: "lab",
    attrs: { tabindex: "-1", "data-state": "active" },
  });
  const labTop = makeNode("div", { className: "labTop flex between" });
  const previewTitle = makeNode("h2", { id: "previewTitle", className: "small" });
  const previewBadge = makeNode("span", { id: "previewBadge", className: "mono badge", text: "v0.8.0" });
  labTop.appendChild(previewTitle);
  labTop.appendChild(previewBadge);

  const progress = makeNode("ol", { className: "progress" });
  for (let i = 0; i < 6; i += 1) {
    progress.appendChild(makeNode("li", { className: i === 0 ? "on" : "" }));
  }

  const canvas = makeNode("div", { className: "canvas" });
  const board = makeNode("div", { className: "board" });
  const listHead = makeNode("div", { className: "listHead flex between" });
  const counter = makeNode("span", { id: "counter", className: "count" });
  listHead.appendChild(counter);
  const tasks = makeNode("ul", { id: "tasks", className: "tasks" });
  board.appendChild(listHead);
  board.appendChild(tasks);
  canvas.appendChild(board);

  const prompt = makeNode("div", { className: "prompt" });
  const stage = makeNode("h3", { className: "stage" });
  const num = makeNode("span", { id: "num", className: "mono", text: "01 / 06" });
  const step = makeNode("span", { id: "step" });
  stage.appendChild(num);
  stage.appendChild(step);
  const explain = makeNode("p", { id: "explain" });
  const actions = makeNode("div", { id: "demoActions", className: "flex" });
  const demoCtaLink = makeNode("a", { id: "demoCtaLink", className: "button primary", attrs: { href: "#setup" } });
  const note = makeNode("span", { id: "note", className: "small" });
  actions.appendChild(demoCtaLink);
  actions.appendChild(note);
  prompt.appendChild(stage);
  prompt.appendChild(explain);
  prompt.appendChild(actions);

  preview.appendChild(labTop);
  preview.appendChild(progress);
  preview.appendChild(canvas);
  preview.appendChild(prompt);

  const live = makeNode("div", { id: "live" });
  const demoCopy = makeNode("script", {
    id: "demo-copy",
    attrs: { type: "application/json" },
    text: extractDemoCopyJson(locale),
  });

  body.appendChild(langMenu);
  body.appendChild(preview);
  body.appendChild(live);
  body.appendChild(demoCopy);

  const doc = {
    documentElement: root,
    get activeElement() {
      return docRef.activeElement;
    },
    set activeElement(v) {
      docRef.activeElement = v;
    },
    addEventListener: (type, fn) => {
      const list = docRef.docListeners.get(type) || [];
      list.push(fn);
      docRef.docListeners.set(type, list);
    },
    dispatchDoc: async (type, event = {}) => {
      for (const fn of docRef.docListeners.get(type) || []) {
        await fn(event);
      }
    },
    createElement: (tag) => makeNode(tag),
    createElementNS: (ns, tag) => makeNode(tag, { ns }),
    getElementById: (id) => root.querySelector(`#${id}`),
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    createRange: () => ({ selectNodeContents() {} }),
    execCommand: () => false,
  };

  const replaceStateCalls = [];
  const winListeners = new Map();
  const win = {
    location: location || {
      pathname: home(locale),
      search: "",
      hash: "",
    },
    history: {
      replaceState: (...args) => replaceStateCalls.push(args),
    },
    addEventListener: (type, fn) => {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    dispatchWindow: (type, event = {}) => {
      for (const fn of winListeners.get(type) || []) {
        fn(event);
      }
    },
    navigator,
    localStorage,
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    setTimeout: () => 1,
    clearTimeout: () => {},
  };

  if (throwSessionStorage) {
    Object.defineProperty(win, "sessionStorage", {
      get() {
        throw new DOMException("Storage blocked", "SecurityError");
      },
    });
  } else {
    win.sessionStorage = sessionStorage;
  }

  initApp(doc, win);

  return {
    doc,
    win,
    body,
    preview,
    previewTitle,
    live,
    langMenu,
    langSummary,
    langLinks,
    focusLog: docRef.focusLog,
    replaceStateCalls,
    el: (id) => doc.getElementById(id),
    taskButtons: () => doc.getElementById("tasks").querySelectorAll("button[data-task]"),
  };
}

test("multi-locale switching (zh -> de -> ja -> ru -> pt) preserves 6-step demo state via one-shot sessionStorage handoff", async () => {
  const sharedSession = createMemoryStorage();

  const zh = mountLocaleApp({ locale: "zh", sessionStorage: sharedSession });
  await zh.el("next").dispatch("click");
  await zh.el("next").dispatch("click");
  await zh.el("next").dispatch("click");
  await zh.taskButtons()[0].dispatch("click");
  await zh.taskButtons()[0].dispatch("click");
  assert.equal(zh.el("num").textContent, "03 / 06");
  assert.equal(zh.el("counter").textContent, `1${COPIES.zh.preview.counterSuffix}`);

  await zh.langLinks.de.dispatch("click", { button: 0 });
  assert.equal(zh.langLinks.de.getAttribute("href"), "/de/");
  assert.equal(sharedSession.getItem("featctl-demo-handoff"), "1.2.1111.1.p.1.1");

  const de = mountLocaleApp({ locale: "de", sessionStorage: sharedSession });
  assert.equal(de.el("num").textContent, "03 / 06");
  assert.equal(de.el("step").textContent, COPIES.de.preview.phases.commitA.title);
  assert.equal(de.el("counter").textContent, `1${COPIES.de.preview.counterSuffix}`);
  assert.equal(sharedSession.getItem("featctl-demo-handoff"), null);

  await de.el("next").dispatch("click");
  assert.equal(de.el("num").textContent, "04 / 06");
  assert.equal(de.preview.dataset.state, "reject");
  await de.langLinks.ja.dispatch("click", { button: 0 });

  const ja = mountLocaleApp({ locale: "ja", sessionStorage: sharedSession });
  assert.equal(ja.el("num").textContent, "04 / 06");
  assert.equal(ja.preview.dataset.state, "reject");
  assert.equal(ja.el("step").textContent, COPIES.ja.preview.phases.checkA.title);
  assert.equal(ja.el("counter").textContent, `1${COPIES.ja.preview.counterSuffix}`);
  assert.equal(sharedSession.getItem("featctl-demo-handoff"), null);

  await ja.el("next").dispatch("click");
  assert.equal(ja.el("num").textContent, "05 / 06");
  await ja.langLinks.ru.dispatch("click", { button: 0 });

  const ru = mountLocaleApp({ locale: "ru", sessionStorage: sharedSession });
  assert.equal(ru.el("num").textContent, "05 / 06");
  assert.equal(ru.el("step").textContent, COPIES.ru.preview.phases.commitB.title);
  assert.equal(ru.el("counter").textContent, `2${COPIES.ru.preview.counterSuffix}`);

  await ru.el("next").dispatch("click");
  assert.equal(ru.el("num").textContent, "06 / 06");
  assert.equal(ru.preview.dataset.state, "pass");
  await ru.langLinks.pt.dispatch("click", { button: 0 });

  const pt = mountLocaleApp({ locale: "pt", sessionStorage: sharedSession });
  assert.equal(pt.el("num").textContent, "06 / 06");
  assert.equal(pt.preview.dataset.state, "pass");
  assert.equal(pt.el("step").textContent, COPIES.pt.preview.phases.checkB.title);
  assert.equal(pt.el("counter").textContent, `0${COPIES.pt.preview.counterSuffix}`);
  assert.equal(sharedSession.getItem("featctl-demo-handoff"), null);

  const ptReloaded = mountLocaleApp({ locale: "pt", sessionStorage: sharedSession });
  assert.equal(ptReloaded.el("num").textContent, "01 / 06");
  assert.equal(ptReloaded.preview.dataset.state, "active");
});

test("blocked sessionStorage uses ?demo= fallback, cleans URL with replaceState, and pageshow restores all 10 baseHrefs", async () => {
  const zh = mountLocaleApp({ locale: "zh", throwSessionStorage: true });
  await zh.el("next").dispatch("click");
  await zh.el("next").dispatch("click");
  await zh.el("next").dispatch("click");
  await zh.el("next").dispatch("click");
  assert.equal(zh.el("num").textContent, "04 / 06");

  await zh.langLinks.de.dispatch("click", { button: 0 });
  const deHref = zh.langLinks.de.getAttribute("href");
  assert.equal(deHref, "/de/?demo=1.3.1111.1.p.1.1");

  await zh.langLinks.ru.dispatch("click", { button: 0 });
  assert.equal(zh.langLinks.ru.getAttribute("href"), "/ru/?demo=1.3.1111.1.p.1.1");

  zh.win.dispatchWindow("pageshow");
  for (const entry of LANGS) {
    assert.equal(
      zh.langLinks[entry.code].getAttribute("href"),
      home(entry.code),
      `pageshow must restore clean baseHref for ${entry.code}`
    );
  }

  const de = mountLocaleApp({
    locale: "de",
    throwSessionStorage: true,
    location: { pathname: "/de/", search: "?demo=1.3.1111.1.p.1.1", hash: "#preview" },
  });
  assert.equal(de.el("num").textContent, "04 / 06");
  assert.equal(de.preview.dataset.state, "reject");
  assert.equal(de.el("counter").textContent, `1${COPIES.de.preview.counterSuffix}`);
  assert.deepEqual(de.replaceStateCalls, [[null, "", "/de/#preview"]]);
});

test("clicking current locale prevents navigation and closes langMenu without writing handoff", async () => {
  const sharedSession = createMemoryStorage();
  const de = mountLocaleApp({ locale: "de", sessionStorage: sharedSession });

  await de.el("next").dispatch("click");
  de.langMenu.open = true;

  const evt = await de.langLinks.de.dispatch("click", { button: 0 });
  assert.equal(evt.defaultPrevented, true);
  assert.equal(de.langMenu.open, false);
  assert.equal(sharedSession.getItem("featctl-demo-handoff"), null);
  assert.equal(de.langLinks.de.getAttribute("href"), "/de/");

  const blocked = mountLocaleApp({ locale: "ja", throwSessionStorage: true });
  await blocked.el("next").dispatch("click");
  blocked.langMenu.open = true;
  const blockedEvt = await blocked.langLinks.ja.dispatch("click", { button: 0 });
  assert.equal(blockedEvt.defaultPrevented, true);
  assert.equal(blocked.langMenu.open, false);
  assert.equal(blocked.langLinks.ja.getAttribute("href"), "/ja/");
});

test("Escape closes open langMenu and focuses summary; clicking outside closes langMenu", async () => {
  const f = mountLocaleApp({ locale: "fr" });

  await f.doc.dispatchDoc("keydown", { key: "Escape" });
  assert.equal(f.langMenu.open, false);
  assert.equal(f.focusLog.length, 0);

  f.langMenu.open = true;
  await f.doc.dispatchDoc("keydown", { key: "Escape" });
  assert.equal(f.langMenu.open, false);
  assert.equal(f.doc.activeElement, f.langSummary);
  assert.deepEqual(f.langSummary.lastFocusOptions, { preventScroll: true });

  f.langMenu.open = true;
  await f.langSummary.dispatch("click", { button: 0 });
  assert.equal(f.langMenu.open, true);

  await f.previewTitle.dispatch("click", { button: 0 });
  assert.equal(f.langMenu.open, false);
});

test("initApp never auto-redirects or mutates window.location based on navigator.language(s)", () => {
  for (const [locale, browserLangs] of [
    ["de", ["ja-JP", "en-US"]],
    ["zh", ["en-US", "fr-FR"]],
    ["ja", ["ru-RU", "de-DE"]],
  ]) {
    const mutations = [];
    const targetLocation = {
      pathname: home(locale),
      search: "",
      hash: "",
      href: `https://feat.xiaoxiaodong.ai${home(locale)}`,
      assign: (...args) => mutations.push(["assign", ...args]),
      replace: (...args) => mutations.push(["replace", ...args]),
      reload: (...args) => mutations.push(["reload", ...args]),
    };
    const proxyLocation = new Proxy(targetLocation, {
      set(obj, prop, value) {
        mutations.push(["set", String(prop), value]);
        obj[prop] = value;
        return true;
      },
    });

    const f = mountLocaleApp({
      locale,
      location: proxyLocation,
      navigator: {
        language: browserLangs[0],
        languages: browserLangs,
      },
    });

    assert.deepEqual(mutations, [], `initApp on ${locale} must never redirect or mutate location`);
    assert.deepEqual(f.replaceStateCalls, []);
    assert.equal(proxyLocation.pathname, home(locale));
  }
});

test("#live announcements use CJK full stop on zh-CN/zh-Hant/ja and ASCII period+space on non-CJK locales", async () => {
  const cjkLocales = ["zh", "zh-hant", "ja"];
  for (const locale of cjkLocales) {
    const f = mountLocaleApp({ locale });
    await f.el("next").dispatch("click");
    const msg = f.live.textContent;
    const designTitle = COPIES[locale].preview.phases.design.title;
    assert.ok(
      msg.startsWith(`02 / 06 ${designTitle}。`),
      `${locale}: expected CJK full-stop joiner in "${msg}"`
    );
    assert.equal(msg.includes("。。"), false, `${locale}: must not duplicate CJK period`);
    assert.equal(msg.includes(". "), false, `${locale}: must not use ASCII ". " separator`);
  }

  const spacedLocales = ["de", "ru", "en", "pt", "fr", "es", "ko"];
  for (const locale of spacedLocales) {
    const f = mountLocaleApp({ locale });
    await f.el("next").dispatch("click");
    const msg = f.live.textContent;
    const designTitle = COPIES[locale].preview.phases.design.title;
    assert.ok(
      msg.startsWith(`02 / 06 ${designTitle}. `),
      `${locale}: expected ASCII ". " joiner in "${msg}"`
    );
    assert.equal(msg.includes(".."), false, `${locale}: must not duplicate ASCII period`);
    assert.equal(msg.includes("。"), false, `${locale}: must not use CJK full stop`);
  }
});
