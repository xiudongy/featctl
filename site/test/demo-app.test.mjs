import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { initApp } from "../src/app.js";
import { LANGS, getLang, home } from "../src/langs.js";
import { renderPage } from "../src/template.js";
import { SITE_DIR } from "../scripts/build.mjs";

const ZH_COPY = JSON.parse(fs.readFileSync(path.join(SITE_DIR, "content", "zh.json"), "utf8"));
const EN_COPY = JSON.parse(fs.readFileSync(path.join(SITE_DIR, "content", "en.json"), "utf8"));

function extractDemoCopyJson(locale) {
  const copy = locale === "zh" ? ZH_COPY : EN_COPY;
  const html = renderPage(copy, locale, "testver1");
  const match = html.match(/<script\s+type="application\/json"\s+id="demo-copy">([\s\S]*?)<\/script>/);
  assert.ok(match, `rendered ${locale} HTML must include #demo-copy script`);
  return match[1];
}

function camelDataKey(attr) {
  return attr
    .slice(5)
    .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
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
      scrollCalls: [],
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
        const evt = {
          target: node,
          preventDefault() {},
          ...event,
        };
        let cur = node;
        while (cur) {
          for (const fn of cur._listeners.get(type) || []) {
            await fn(evt);
          }
          cur = cur.parentNode;
        }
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
      scrollIntoView: (opts) => {
        node.scrollCalls.push(opts || null);
      },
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
    dump: () => Object.fromEntries(map.entries()),
  };
}

function mountFixture({
  locale = "en",
  localStorage = createMemoryStorage(),
  sessionStorage = createMemoryStorage(),
  throwLocalStorage = false,
  throwSessionStorage = false,
  location = null,
  clipboard = null,
} = {}) {
  const docRef = { activeElement: null, focusLog: [] };
  const { makeNode } = createFakeDom(docRef);

  const langMeta = getLang(locale);
  const root = makeNode("html", { attrs: { lang: langMeta.html } });
  const body = makeNode("body");
  root.appendChild(body);

  const langMenu = makeNode("details", { id: "langMenu", className: "langMenu" });
  const langSummary = makeNode("summary", { className: "ghost", text: langMeta.shortName });
  const langList = makeNode("ul", { className: "langList" });
  const langLinksByCode = {};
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
    langLinksByCode[entry.code] = a;
    li.appendChild(a);
    langList.appendChild(li);
  }
  langMenu.appendChild(langSummary);
  langMenu.appendChild(langList);
  const otherCode = locale === "zh" ? "en" : "zh";
  const langLink = langLinksByCode[otherCode];
  const themeUse = makeNode("use", { attrs: { href: "#moon" }, ns: "http://www.w3.org/2000/svg" });
  const themeSvg = makeNode("svg", { ns: "http://www.w3.org/2000/svg" });
  themeSvg.appendChild(themeUse);
  const themeBtn = makeNode("button", {
    id: "theme",
    attrs: {
      "data-light-label": "Use light mode",
      "data-dark-label": "Use dark mode",
      "data-switched-light": "Light mode enabled.",
      "data-switched-dark": "Dark mode enabled.",
    },
  });
  themeBtn.appendChild(themeSvg);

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

  const setupSection = makeNode("section", {
    id: "setup",
    attrs: {
      "data-copy-label": "Copy",
      "data-copied-label": "Copied",
      "data-copy-manual-label": "Selected. Copy manually.",
    },
  });
  const runtimes = makeNode("div", { id: "runtimes", className: "pick" });
  const rtCodex = makeNode("button", {
    attrs: {
      "data-runtime": "codex",
      "data-command": "featctl init --runtime codex --forge local",
      "data-label": "Codex",
      "data-skill-dir": ".codex/prompts/featctl",
    },
  });
  const rtClaude = makeNode("button", {
    attrs: {
      "data-runtime": "claude",
      "data-command": "featctl init --runtime claude --forge local",
      "data-label": "Claude Code",
      "data-skill-dir": ".claude/commands/featctl",
    },
  });
  runtimes.appendChild(rtCodex);
  runtimes.appendChild(rtClaude);
  const initCode = makeNode("code", { id: "init", text: "featctl init --runtime codex --forge local" });
  const skillDir = makeNode("code", { id: "skillDir", text: ".codex/prompts/featctl" });
  const agent = makeNode("span", { id: "agent", text: "Codex" });
  const copyBtn = makeNode("button", {
    attrs: { "data-copy": "init", "data-default-aria": "Copy init command" },
  });
  copyBtn.appendChild(makeNode("svg", { ns: "http://www.w3.org/2000/svg" }));
  copyBtn.appendChild(makeNode("span", { text: "Copy" }));
  setupSection.appendChild(runtimes);
  setupSection.appendChild(initCode);
  setupSection.appendChild(skillDir);
  setupSection.appendChild(agent);
  setupSection.appendChild(copyBtn);

  const live = makeNode("div", { id: "live" });
  const demoCopy = makeNode("script", {
    id: "demo-copy",
    attrs: { type: "application/json" },
    text: extractDemoCopyJson(locale),
  });

  body.appendChild(langMenu);
  body.appendChild(themeBtn);
  body.appendChild(preview);
  body.appendChild(setupSection);
  body.appendChild(live);
  body.appendChild(demoCopy);

  const docListeners = new Map();
  const doc = {
    documentElement: root,
    get activeElement() {
      return docRef.activeElement;
    },
    set activeElement(v) {
      docRef.activeElement = v;
    },
    addEventListener: (type, fn) => {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    createElement: (tag) => makeNode(tag),
    createElementNS: (ns, tag) => makeNode(tag, { ns }),
    getElementById: (id) => root.querySelector(`#${id}`),
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    createRange: () => ({
      selectNodeContents() {},
    }),
    execCommand: () => false,
  };

  const replaceStateCalls = [];
  const winListeners = new Map();
  const win = {
    location: location || {
      pathname: locale === "zh" ? "/" : "/en/",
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
    navigator: clipboard ? { clipboard } : {},
    getSelection: () => ({
      removeAllRanges() {},
      addRange() {},
    }),
    setTimeout: () => 1,
    clearTimeout: () => {},
  };

  if (throwLocalStorage) {
    Object.defineProperty(win, "localStorage", {
      get() {
        throw new DOMException("Storage blocked", "SecurityError");
      },
    });
  } else {
    win.localStorage = localStorage;
  }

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
    root,
    preview,
    live,
    langMenu,
    langLink,
    langLinksByCode,
    themeBtn,
    rtClaude,
    initCode,
    copyBtn,
    focusLog: docRef.focusLog,
    replaceStateCalls,
    el: (id) => doc.getElementById(id),
    litCount: () => preview.querySelectorAll(".progress li.on").length,
    taskButtons: () => doc.getElementById("tasks").querySelectorAll("button[data-task]"),
    taskRows: () => doc.getElementById("tasks").querySelectorAll(".task"),
  };
}

test("full 6-step interactive demo flow updates DOM, progress, visual state, and ARIA live announcements", async () => {
  const f = mountFixture({ locale: "en" });

  assert.equal(f.focusLog.length, 0);
  assert.equal(f.live.textContent, "");
  assert.equal(f.preview.dataset.state, "active");
  assert.equal(f.litCount(), 1);
  assert.equal(f.el("num").textContent, "01 / 06");
  assert.equal(f.el("counter").textContent, "2 open");
  assert.equal(f.el("views").hidden, true);
  assert.equal(f.el("filterBar").hidden, true);
  assert.equal(f.el("backDesign").hidden, true);
  assert.equal(f.el("previewBadge"), null);
  assert.equal(f.el("demoCtaLink"), null);
  assert.ok(f.el("restart"));
  assert.ok(f.el("next"));
  assert.equal(f.taskButtons().length, 4);

  await f.el("next").dispatch("click");
  assert.equal(f.el("num").textContent, "02 / 06");
  assert.equal(f.litCount(), 2);
  assert.equal(f.el("views").hidden, false);
  assert.equal(f.el("filterBar").hidden, false);
  assert.equal(f.el("after").getAttribute("aria-pressed"), "true");
  assert.equal(f.el("backDesign").hidden, true);

  await f.el("before").dispatch("click");
  assert.equal(f.el("before").getAttribute("aria-pressed"), "true");
  assert.equal(f.el("filterBar").hidden, true);

  await f.el("next").dispatch("click");
  assert.equal(f.el("num").textContent, "02 / 06");
  assert.equal(f.el("after").getAttribute("aria-pressed"), "true");
  assert.equal(f.el("filter").getAttribute("aria-checked"), "true");
  assert.equal(f.taskButtons().length, 2);

  await f.el("next").dispatch("click");
  assert.equal(f.el("num").textContent, "03 / 06");
  assert.equal(f.litCount(), 3);
  assert.equal(f.el("views").hidden, true);
  assert.equal(f.el("backDesign").hidden, false);
  assert.equal(f.taskButtons().length, 2);

  await f.taskButtons()[0].dispatch("click");
  assert.equal(f.taskButtons().length, 1);
  assert.equal(f.el("counter").textContent, "1 open");

  await f.taskButtons()[0].dispatch("click");
  assert.equal(f.taskButtons().length, 0);
  assert.equal(f.el("tasks").querySelectorAll("li.empty").length, 1);
  assert.equal(f.el("counter").textContent, "1 open");
  assert.match(f.live.textContent, /1 open/);

  await f.el("next").dispatch("click");
  assert.equal(f.el("num").textContent, "04 / 06");
  assert.equal(f.litCount(), 4);
  assert.equal(f.preview.dataset.state, "reject");
  assert.equal(f.el("counter").textContent, "1 open");
  assert.equal(f.el("tasks").querySelectorAll("li.empty").length, 1);
  assert.match(f.live.textContent, /request_changes/);
  assert.match(f.live.textContent, /1 open/);

  await f.el("filter").dispatch("click");
  assert.equal(f.taskButtons().length, 0);
  assert.equal(f.taskRows().length, 4);
  assert.equal(f.el("counter").textContent, "1 open");

  await f.el("next").dispatch("click");
  assert.equal(f.el("num").textContent, "05 / 06");
  assert.equal(f.litCount(), 5);
  assert.equal(f.preview.dataset.state, "active");
  assert.equal(f.el("counter").textContent, "2 open");
  assert.equal(f.taskButtons().length, 2);

  await f.taskButtons()[0].dispatch("click");
  await f.taskButtons()[0].dispatch("click");
  assert.equal(f.el("counter").textContent, "0 open");
  assert.match(f.live.textContent, /0 open/);

  await f.el("next").dispatch("click");
  assert.equal(f.el("num").textContent, "06 / 06");
  assert.equal(f.litCount(), 6);
  assert.equal(f.preview.dataset.state, "pass");
  assert.equal(f.el("counter").textContent, "0 open");
  assert.equal(f.el("next").querySelector("use").getAttribute("href"), "#again");
  assert.match(f.live.textContent, /0 open/);

  await f.el("filter").dispatch("click");
  assert.equal(f.taskButtons().length, 0);
  assert.equal(f.taskRows().length, 4);
  assert.equal(f.el("counter").textContent, "0 open");

  await f.el("next").dispatch("click");
  assert.equal(f.el("num").textContent, "01 / 06");
  assert.equal(f.litCount(), 1);
  assert.equal(f.preview.dataset.state, "active");
  assert.equal(f.el("counter").textContent, "2 open");

  await f.el("next").dispatch("click");
  await f.el("restart").dispatch("click");
  assert.equal(f.el("num").textContent, "01 / 06");
});

test("language switch preserves state via one-shot sessionStorage handoff and refresh resets to step 1", async () => {
  const sharedSession = createMemoryStorage();
  const zh = mountFixture({ locale: "zh", sessionStorage: sharedSession });

  await zh.el("next").dispatch("click");
  await zh.el("next").dispatch("click");
  await zh.el("next").dispatch("click");
  await zh.el("next").dispatch("click");
  assert.equal(zh.el("num").textContent, "04 / 06");
  await zh.el("filter").dispatch("click");
  assert.equal(zh.el("filter").getAttribute("aria-checked"), "false");

  await zh.langLink.dispatch("click", { button: 0, ctrlKey: true });
  assert.equal(sharedSession.getItem("featctl-demo-handoff"), null);

  await zh.langLink.dispatch("click", { button: 0 });
  assert.equal(zh.langLink.getAttribute("href"), "/en/");
  assert.equal(sharedSession.getItem("featctl-demo-handoff"), "1.3.1111.0.p.1.1");

  const enRestored = mountFixture({ locale: "en", sessionStorage: sharedSession });
  assert.equal(enRestored.el("num").textContent, "04 / 06");
  assert.equal(enRestored.preview.dataset.state, "reject");
  assert.equal(enRestored.el("counter").textContent, "1 open");
  assert.equal(enRestored.el("filter").getAttribute("aria-checked"), "false");
  assert.equal(enRestored.taskRows().length, 4);
  assert.equal(enRestored.focusLog.length, 0);
  assert.equal(enRestored.live.textContent, "");
  assert.equal(sharedSession.getItem("featctl-demo-handoff"), null);

  const enRefreshed = mountFixture({ locale: "en", sessionStorage: sharedSession });
  assert.equal(enRefreshed.el("num").textContent, "01 / 06");
  assert.equal(enRefreshed.preview.dataset.state, "active");
  assert.equal(enRefreshed.el("counter").textContent, "2 open");
});

test("blocked sessionStorage falls back to ?demo= URL handoff and replaceState cleans URL so refresh resets", async () => {
  const zh = mountFixture({ locale: "zh", throwSessionStorage: true });

  await zh.el("next").dispatch("click");
  await zh.el("next").dispatch("click");
  await zh.el("next").dispatch("click");
  await zh.taskButtons()[0].dispatch("click");
  await zh.taskButtons()[0].dispatch("click");
  assert.equal(zh.el("num").textContent, "03 / 06");
  assert.equal(zh.el("counter").textContent, "1 项未完成");

  await zh.langLink.dispatch("click", { button: 0 });
  assert.equal(zh.langLink.getAttribute("href"), "/en/?demo=1.2.1111.1.p.1.1");

  zh.win.dispatchWindow("pageshow");
  assert.equal(zh.langLink.getAttribute("href"), "/en/");

  await zh.langLink.dispatch("click", { button: 0 });
  assert.equal(zh.langLink.getAttribute("href"), "/en/?demo=1.2.1111.1.p.1.1");
  await zh.langLink.dispatch("click", { button: 0, metaKey: true });
  assert.equal(zh.langLink.getAttribute("href"), "/en/");

  const en = mountFixture({
    locale: "en",
    throwSessionStorage: true,
    location: {
      pathname: "/en/",
      search: "?demo=1.2.1111.1.p.1.1",
      hash: "#preview",
    },
  });
  assert.equal(en.el("num").textContent, "03 / 06");
  assert.equal(en.el("counter").textContent, "1 open");
  assert.equal(en.el("tasks").querySelectorAll("li.empty").length, 1);
  assert.equal(en.focusLog.length, 0);
  assert.equal(en.live.textContent, "");
  assert.deepEqual(en.replaceStateCalls, [[null, "", "/en/#preview"]]);

  const enRefreshed = mountFixture({
    locale: "en",
    throwSessionStorage: true,
    location: { pathname: "/en/", search: "", hash: "#preview" },
  });
  assert.equal(enRefreshed.el("num").textContent, "01 / 06");
  assert.equal(enRefreshed.el("counter").textContent, "2 open");
});

test("SecurityError getters on both localStorage and sessionStorage do not break initApp controls or demo", async () => {
  const written = [];
  const f = mountFixture({
    locale: "en",
    throwLocalStorage: true,
    throwSessionStorage: true,
    clipboard: {
      writeText: async (text) => written.push(text),
    },
  });

  await f.themeBtn.dispatch("click");
  assert.equal(f.root.classList.contains("dark"), true);

  await f.rtClaude.dispatch("click");
  assert.equal(f.initCode.textContent, "featctl init --runtime claude --forge local");

  await f.copyBtn.dispatch("click");
  assert.deepEqual(written, ["featctl init --runtime claude --forge local"]);

  await f.el("next").dispatch("click");
  assert.equal(f.el("num").textContent, "02 / 06");
});

test("focus management preserves or advances focus safely on task toggles, empty list, and Back to design", async () => {
  const f = mountFixture({ locale: "en" });

  assert.equal(f.focusLog.length, 0);

  const task1Label = f.taskButtons()[1].querySelector(".label");
  await task1Label.dispatch("click");
  assert.equal(f.doc.activeElement.getAttribute("data-task"), "1");
  assert.deepEqual(f.doc.activeElement.lastFocusOptions, { preventScroll: true });

  await f.el("next").dispatch("click");
  await f.el("next").dispatch("click");
  await f.el("next").dispatch("click");
  assert.equal(f.el("num").textContent, "03 / 06");
  assert.deepEqual(
    f.taskButtons().map((b) => b.getAttribute("data-task")),
    ["1", "3"]
  );

  await f.taskButtons()[0].dispatch("click");
  assert.equal(f.doc.activeElement.getAttribute("data-task"), "3");
  assert.deepEqual(f.doc.activeElement.lastFocusOptions, { preventScroll: true });

  await f.taskButtons()[0].dispatch("click");
  assert.equal(f.doc.activeElement, f.el("filter"));
  assert.deepEqual(f.el("filter").lastFocusOptions, { preventScroll: true });

  await f.el("next").dispatch("click");
  await f.el("next").dispatch("click");
  assert.equal(f.el("num").textContent, "05 / 06");
  assert.deepEqual(
    f.taskButtons().map((b) => b.getAttribute("data-task")),
    ["1", "3"]
  );
  await f.taskButtons()[1].dispatch("click");
  assert.equal(f.doc.activeElement.getAttribute("data-task"), "1");
  assert.deepEqual(f.doc.activeElement.lastFocusOptions, { preventScroll: true });

  await f.el("backDesign").dispatch("click");
  assert.equal(f.el("num").textContent, "02 / 06");
  assert.equal(f.el("backDesign").hidden, true);
  assert.equal(f.doc.activeElement, f.el("after"));
  assert.deepEqual(f.el("after").lastFocusOptions, { preventScroll: true });
});
