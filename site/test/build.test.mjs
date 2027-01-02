import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import {
  BUDGET_GZIP_BYTES,
  DEFAULT_FORGE,
  DOCS_URLS,
  INSTALL_COMMAND,
  REPO_URL,
  RUNTIMES,
  VERSION,
  initCommand,
} from "../src/facts.js";
import { LANGS, home } from "../src/langs.js";
import { escapeHtml } from "../src/template.js";
import { initApp } from "../src/app.js";
import { buildSite, validateContentParity } from "../scripts/build.mjs";
import { runChecks } from "../scripts/check.mjs";

let tempDir;
let buildResult;

before(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-site-build-"));
  buildResult = buildSite({ outDir: tempDir });
});

after(() => {
  if (tempDir) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("built site passes full check suite and stays under 80 KiB gzip-9 budget", () => {
  const checkResult = runChecks({ distDir: tempDir });
  assert.equal(checkResult.ok, true);
  assert.match(buildResult.assetVersion, /^[0-9a-f]{8}$/);

  for (const code of ["zh", "en"]) {
    const budget = checkResult.budgets[code];
    assert.ok(budget.totalBytes > 0);
    assert.ok(
      budget.totalBytes <= BUDGET_GZIP_BYTES,
      `${code} gzip-9 total ${budget.totalBytes} exceeds ${BUDGET_GZIP_BYTES}`
    );
  }
});

test("rendered zh and en HTML pages meet structural, no-JS, and zero-dead-button rules", () => {
  const pages = [
    { code: "zh", file: "index.html", htmlLang: "zh-CN", docsUrl: DOCS_URLS.zh },
    { code: "en", file: "en/index.html", htmlLang: "en", docsUrl: DOCS_URLS.en },
  ];

  for (const page of pages) {
    const html = fs.readFileSync(path.join(tempDir, page.file), "utf8");
    assert.match(html, new RegExp(`^<!doctype html>\\n<html lang="${page.htmlLang}">`));
    assert.ok(html.includes(`href="/site.css?v=${buildResult.assetVersion}"`));
    assert.ok(html.includes(`src="/app.js?v=${buildResult.assetVersion}"`));
    assert.ok(html.includes(`featctl v${VERSION}`));
    assert.ok(html.includes(`href="${page.docsUrl}"`));
    assert.ok(html.includes(`href="${REPO_URL}"`));
    assert.ok(html.includes('<details id="langMenu" class="langMenu">'));
    for (const entry of LANGS) {
      const expectedAttr = `data-lang-link="${entry.code}" href="${home(entry.code)}" lang="${entry.html}" hreflang="${entry.html}"${entry.code === page.code ? ' aria-current="page"' : ""}`;
      assert.ok(
        html.includes(expectedAttr),
        `${page.file} missing language menu link for ${entry.code}`
      );
    }
    assert.ok(html.includes("<noscript><style>.js-only{display:none!important}</style></noscript>"));
    assert.ok(html.includes(INSTALL_COMMAND));

    for (const rt of RUNTIMES) {
      assert.ok(html.includes(initCommand(rt.id, DEFAULT_FORGE)));
      assert.ok(html.includes(rt.skillDir));
    }

    const previewSection = html.match(/<section\b[^>]*\bid="preview"[\s\S]*?<\/section>/i)?.[0] || "";
    assert.ok(previewSection.length > 0);
    assert.equal(/<button\b/i.test(previewSection), false);

    const faqMatches = html.match(/<details>/g) || [];
    assert.equal(faqMatches.length, 3);
    assert.ok(html.includes("[checker].enforce"));
    assert.ok(html.includes("request_changes"));
    assert.ok(html.includes("--pack"));
    assert.ok(html.includes("--result-file"));
  }
});

test("escapeHtml escapes HTML special characters", () => {
  assert.equal(escapeHtml(`<a href="x">&'test'`), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;test&#39;");
});

test("guards catch budget overflow, missing content keys, and dead preview buttons", () => {
  assert.throws(
    () => runChecks({ distDir: tempDir, budgetBytes: 100 }),
    /exceeds budget/
  );

  assert.throws(
    () => validateContentParity({ a: "ok", b: "ok" }, { a: "ok" }),
    /missing in zh: b/
  );

  assert.throws(
    () => validateContentParity({ a: "ok" }, { a: "   " }),
    /non-empty string/
  );

  const brokenDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-site-broken-"));
  try {
    buildSite({ outDir: brokenDir });
    const indexPath = path.join(brokenDir, "index.html");
    const brokenHtml = fs
      .readFileSync(indexPath, "utf8")
      .replace('<div class="prompt">', '<div class="prompt"><button type="button">Dead</button>');
    fs.writeFileSync(indexPath, brokenHtml, "utf8");
    assert.throws(() => runChecks({ distDir: brokenDir }), /#preview must not contain <button>/);
  } finally {
    fs.rmSync(brokenDir, { recursive: true, force: true });
  }
});

function createFakeEl({ id = "", dataset = {}, textContent = "", children = {} } = {}) {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  const el = {
    id,
    dataset: { ...dataset },
    textContent,
    title: "",
    hidden: false,
    focused: false,
    classList: {
      add: (c) => classes.add(c),
      contains: (c) => classes.has(c),
      toggle: (c) => {
        if (classes.has(c)) {
          classes.delete(c);
          return false;
        }
        classes.add(c);
        return true;
      },
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    addEventListener: (type, fn) => {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatch: async (type, event = {}) => {
      for (const fn of listeners.get(type) || []) {
        await fn(event);
      }
    },
    querySelector: (sel) => children[sel] || null,
    querySelectorAll: (sel) => children[sel] || [],
    focus: () => {
      el.focused = true;
    },
  };
  return el;
}

function createFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

function setupAppFixture({ clipboard, execCommandResult = false, initialRuntime = null } = {}) {
  const root = createFakeEl();
  const live = createFakeEl({ id: "live" });
  const themeUse = createFakeEl();
  const themeBtn = createFakeEl({
    id: "theme",
    dataset: {
      lightLabel: "Use light mode",
      darkLabel: "Use dark mode",
      switchedLight: "Light mode enabled.",
      switchedDark: "Dark mode enabled.",
    },
    children: { use: themeUse },
  });

  const rtCodex = createFakeEl({
    dataset: {
      runtime: "codex",
      command: "featctl init --runtime codex --forge local",
      label: "Codex",
      skillDir: ".codex/prompts/featctl",
    },
  });
  const rtClaude = createFakeEl({
    dataset: {
      runtime: "claude",
      command: "featctl init --runtime claude --forge local",
      label: "Claude Code",
      skillDir: ".claude/commands/featctl",
    },
  });
  const rtAntigravity = createFakeEl({
    dataset: {
      runtime: "antigravity",
      command: "featctl init --runtime antigravity --forge local",
      label: "Antigravity",
      skillDir: ".agents/workflows/featctl",
    },
  });
  const runtimeButtons = [rtCodex, rtClaude, rtAntigravity];
  const runtimesGroup = createFakeEl({
    id: "runtimes",
    children: { "button[data-runtime]": runtimeButtons },
  });

  const initCode = createFakeEl({ id: "init", textContent: "featctl init --runtime codex --forge local" });
  const skillDirCode = createFakeEl({ id: "skillDir", textContent: ".codex/prompts/featctl" });
  const agentName = createFakeEl({ id: "agent", textContent: "Codex" });

  const copySvg = createFakeEl();
  const copyUse = createFakeEl();
  const copySpan = createFakeEl({ textContent: "Copy" });
  const initCopyBtn = createFakeEl({
    dataset: { copy: "init", defaultAria: "Copy init command" },
    children: { svg: copySvg, use: copyUse, span: copySpan },
  });

  const setupSection = createFakeEl({
    id: "setup",
    dataset: {
      copyLabel: "Copy",
      copiedLabel: "Copied",
      copyManualLabel: "Selected. Copy manually.",
    },
  });

  const byId = new Map([
    ["live", live],
    ["theme", themeBtn],
    ["setup", setupSection],
    ["runtimes", runtimesGroup],
    ["init", initCode],
    ["skillDir", skillDirCode],
    ["agent", agentName],
  ]);

  let selectedRanges = [];
  let execCommandCalls = 0;
  const scheduledTimers = new Map();
  let nextTimerId = 1;

  const doc = {
    documentElement: root,
    activeElement: null,
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => (sel === 'button[data-copy="init"]' ? initCopyBtn : null),
    querySelectorAll: (sel) => (sel === "button[data-copy]" ? [initCopyBtn] : []),
    createRange: () => ({
      selectedNode: null,
      selectNodeContents(node) {
        this.selectedNode = node;
      },
    }),
    execCommand: () => {
      execCommandCalls += 1;
      return execCommandResult;
    },
  };

  for (const btn of runtimeButtons) {
    btn.focus = () => {
      btn.focused = true;
      doc.activeElement = btn;
    };
  }

  const localStorage = createFakeStorage();
  const sessionStorage = createFakeStorage(initialRuntime ? { "featctl-runtime": initialRuntime } : {});

  const win = {
    localStorage,
    sessionStorage,
    navigator: clipboard ? { clipboard } : {},
    getSelection: () => ({
      removeAllRanges: () => {
        selectedRanges = [];
      },
      addRange: (range) => {
        selectedRanges.push(range);
      },
    }),
    setTimeout: (fn) => {
      const id = nextTimerId++;
      scheduledTimers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => {
      scheduledTimers.delete(id);
    },
  };

  initApp(doc, win);

  return {
    root,
    live,
    themeBtn,
    themeUse,
    runtimeButtons,
    runtimesGroup,
    initCode,
    skillDirCode,
    agentName,
    initCopyBtn,
    copySvg,
    copyUse,
    copySpan,
    localStorage,
    sessionStorage,
    doc,
    getSelectedRanges: () => selectedRanges,
    getExecCommandCalls: () => execCommandCalls,
    flushTimers: () => {
      for (const [id, fn] of [...scheduledTimers.entries()]) {
        scheduledTimers.delete(id);
        fn();
      }
    },
  };
}

test("app.js handles theme toggle, runtime persistence/keyboard, and clipboard fallback rules", async () => {
  const written = [];
  const okFixture = setupAppFixture({
    clipboard: {
      writeText: async (text) => {
        written.push(text);
      },
    },
    initialRuntime: "claude",
  });

  assert.equal(okFixture.initCode.textContent, "featctl init --runtime claude --forge local");
  assert.equal(okFixture.skillDirCode.textContent, ".claude/commands/featctl");
  assert.equal(okFixture.agentName.textContent, "Claude Code");

  await okFixture.themeBtn.dispatch("click");
  assert.equal(okFixture.root.classList.contains("dark"), true);
  assert.equal(okFixture.themeUse.getAttribute("href"), "#sun");
  assert.equal(okFixture.themeBtn.getAttribute("aria-pressed"), "true");
  assert.equal(okFixture.localStorage.getItem("featctl-theme"), "dark");
  assert.equal(okFixture.live.textContent, "Dark mode enabled.");

  okFixture.doc.activeElement = okFixture.runtimeButtons[1];
  let prevented = false;
  await okFixture.runtimesGroup.dispatch("keydown", {
    key: "ArrowRight",
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(okFixture.doc.activeElement, okFixture.runtimeButtons[2]);

  await okFixture.runtimeButtons[2].dispatch("click");
  assert.equal(okFixture.initCode.textContent, "featctl init --runtime antigravity --forge local");
  assert.equal(okFixture.skillDirCode.textContent, ".agents/workflows/featctl");
  assert.equal(okFixture.agentName.textContent, "Antigravity");
  assert.equal(okFixture.sessionStorage.getItem("featctl-runtime"), "antigravity");

  await okFixture.initCopyBtn.dispatch("click");
  assert.deepEqual(written, ["featctl init --runtime antigravity --forge local"]);
  assert.equal(okFixture.initCopyBtn.dataset.copyState, "copied");
  assert.equal(okFixture.copyUse.getAttribute("href"), "#check");
  assert.equal(okFixture.copySpan.textContent, "Copied");
  okFixture.flushTimers();
  assert.equal(okFixture.initCopyBtn.dataset.copyState, undefined);
  assert.equal(okFixture.copySpan.textContent, "Copy");

  const deniedFixture = setupAppFixture({
    clipboard: {
      writeText: async () => {
        throw new Error("Permission denied");
      },
    },
    execCommandResult: true,
  });
  await deniedFixture.initCopyBtn.dispatch("click");
  assert.equal(deniedFixture.getExecCommandCalls(), 0);
  assert.equal(deniedFixture.getSelectedRanges().length, 1);
  assert.equal(deniedFixture.getSelectedRanges()[0].selectedNode, deniedFixture.initCode);
  assert.equal(deniedFixture.initCopyBtn.dataset.copyState, "manual");
  assert.equal(deniedFixture.copySvg.hidden, true);
  assert.equal(deniedFixture.copySpan.textContent, "Selected. Copy manually.");

  const legacyOk = setupAppFixture({ clipboard: null, execCommandResult: true });
  await legacyOk.initCopyBtn.dispatch("click");
  assert.equal(legacyOk.getExecCommandCalls(), 1);
  assert.equal(legacyOk.getSelectedRanges().length, 0);
  assert.equal(legacyOk.initCopyBtn.dataset.copyState, "copied");

  const legacyFail = setupAppFixture({ clipboard: null, execCommandResult: false });
  await legacyFail.initCopyBtn.dispatch("click");
  assert.equal(legacyFail.getExecCommandCalls(), 1);
  assert.equal(legacyFail.getSelectedRanges().length, 1);
  assert.equal(legacyFail.initCopyBtn.dataset.copyState, "manual");
});
