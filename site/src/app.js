import {
  DEMO_TASKS,
  createInitialState,
  deriveDemoView,
  deserializeState,
  reduceDemo,
  serializeState,
  visibleTaskIds,
} from "./demo.js";

const THEME_KEY = "featctl-theme";
const RUNTIME_KEY = "featctl-runtime";
const DEMO_HANDOFF_KEY = "featctl-demo-handoff";
const RESET_DELAY_MS = 2400;
const SVG_NS = "http://www.w3.org/2000/svg";

function getStorage(win, kind) {
  try {
    return win?.[kind] ?? null;
  } catch {
    return null;
  }
}

function readStorage(win, kind, key) {
  const storage = getStorage(win, kind);
  if (!storage || typeof storage.getItem !== "function") return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(win, kind, key, value) {
  const storage = getStorage(win, kind);
  if (!storage || typeof storage.setItem !== "function") return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function removeStorage(win, kind, key) {
  const storage = getStorage(win, kind);
  if (!storage || typeof storage.removeItem !== "function") return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function createSvgUse(doc, iconName, size) {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  const use = doc.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `#${iconName}`);
  svg.appendChild(use);
  return svg;
}

function createNode(doc, tag, attrs = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === null) continue;
    if (key === "text") {
      node.textContent = String(val);
    } else if (key === "className") {
      node.className = String(val);
    } else if (key === "hidden") {
      node.hidden = Boolean(val);
    } else {
      node.setAttribute(key, String(val));
    }
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

function clearChildren(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function appendDemoParam(href, serialized) {
  const hashIdx = href.indexOf("#");
  const baseAndQuery = hashIdx === -1 ? href : href.slice(0, hashIdx);
  const hash = hashIdx === -1 ? "" : href.slice(hashIdx);
  const queryIdx = baseAndQuery.indexOf("?");
  const base = queryIdx === -1 ? baseAndQuery : baseAndQuery.slice(0, queryIdx);
  const query = queryIdx === -1 ? "" : baseAndQuery.slice(queryIdx + 1);
  const params = new URLSearchParams(query);
  params.set("demo", serialized);
  return `${base}?${params.toString()}${hash}`;
}

function restoreHandoffState(win) {
  const rawStored = readStorage(win, "sessionStorage", DEMO_HANDOFF_KEY);
  if (rawStored !== null) {
    removeStorage(win, "sessionStorage", DEMO_HANDOFF_KEY);
    const parsed = deserializeState(rawStored);
    if (parsed) return parsed;
  }

  const search = win?.location?.search || "";
  if (search) {
    try {
      const params = new URLSearchParams(search);
      const rawParam = params.get("demo");
      if (rawParam !== null) {
        params.delete("demo");
        const nextQuery = params.toString();
        const nextUrl =
          (win.location.pathname || "/") +
          (nextQuery ? `?${nextQuery}` : "") +
          (win.location.hash || "");
        try {
          win.history?.replaceState?.(null, "", nextUrl);
        } catch {}
        const parsed = deserializeState(rawParam);
        if (parsed) return parsed;
      }
    } catch {}
  }

  return createInitialState();
}

function pickExplain(phaseCopy, variant) {
  if (variant === "before" && phaseCopy.explainBefore) return phaseCopy.explainBefore;
  if (variant === "caught" && phaseCopy.explainCaught) return phaseCopy.explainCaught;
  if (variant === "unfiltered" && phaseCopy.explainUnfiltered) return phaseCopy.explainUnfiltered;
  return phaseCopy.explain;
}

function pickCta(phaseCopy, variant) {
  if (variant === "tryFilter" && phaseCopy.ctaTryFilter) return phaseCopy.ctaTryFilter;
  return phaseCopy.cta;
}

function pickNote(phaseCopy, variant) {
  if (variant === "before" && phaseCopy.noteBefore) return phaseCopy.noteBefore;
  if (variant === "tryFilter" && phaseCopy.noteTryFilter) return phaseCopy.noteTryFilter;
  if (variant === "caught" && phaseCopy.noteCaught) return phaseCopy.noteCaught;
  return phaseCopy.note;
}

export function formatAnnouncement(parts, docLang = "en") {
  const isCjk = /^(zh|ja)\b/i.test(String(docLang || ""));
  const separator = isCjk ? "。" : ".";
  const joiner = isCjk ? "" : " ";
  const cleaned = parts
    .filter((part) => typeof part === "string" || typeof part === "number")
    .map((part) => String(part).trim())
    .filter(Boolean);

  return cleaned
    .map((part, idx) => {
      if (idx === cleaned.length - 1) return part;
      return /[.!?。！？…]["'”’»」』）)\]]*$/.test(part) ? part : `${part}${separator}`;
    })
    .join(joiner);
}

function collectLangLinks(doc) {
  return [...doc.querySelectorAll("a[data-lang-link]")];
}

function mountDemo(doc, win, announce) {
  const preview = doc.getElementById("preview");
  const copyScript = doc.getElementById("demo-copy");
  if (!preview || !copyScript) return;

  let copy;
  try {
    copy = JSON.parse(copyScript.textContent || "");
  } catch {
    return;
  }
  if (!copy || !copy.phases || !copy.tasks) return;

  const previewBadge = doc.getElementById("previewBadge");
  const canvasEl = preview.querySelector(".canvas");
  const boardEl = preview.querySelector(".board");
  const counterEl = doc.getElementById("counter");
  const tasksEl = doc.getElementById("tasks");
  const numEl = doc.getElementById("num");
  const stepEl = doc.getElementById("step");
  const explainEl = doc.getElementById("explain");
  const actionsEl = doc.getElementById("demoActions");
  const ctaLink = doc.getElementById("demoCtaLink");
  const noteEl = doc.getElementById("note");
  const progressItems = [...preview.querySelectorAll(".progress li")];

  if (
    !previewBadge ||
    !canvasEl ||
    !boardEl ||
    !counterEl ||
    !tasksEl ||
    !numEl ||
    !stepEl ||
    !explainEl ||
    !actionsEl ||
    !ctaLink ||
    !noteEl
  ) {
    return;
  }

  const restartBtn = createNode(doc, "button", { type: "button", className: "ghost", id: "restart" }, [
    createSvgUse(doc, "again", 15),
    createNode(doc, "span", { text: copy.reset }),
  ]);
  previewBadge.parentNode.replaceChild(restartBtn, previewBadge);

  const beforeBtn = createNode(doc, "button", { type: "button", id: "before", text: copy.viewBefore });
  const afterBtn = createNode(doc, "button", { type: "button", id: "after", text: copy.viewPreview });
  const viewsEl = createNode(
    doc,
    "div",
    {
      id: "views",
      className: "switcher",
      role: "group",
      "aria-label": copy.viewsLabel,
      hidden: true,
    },
    [beforeBtn, afterBtn]
  );
  canvasEl.insertBefore(viewsEl, boardEl);

  const filterBtn = createNode(
    doc,
    "button",
    { type: "button", role: "switch", id: "filter", "aria-checked": "false" },
    [
      createNode(doc, "span", { text: copy.filterLabel }),
      createNode(doc, "span", { className: "track", "aria-hidden": "true" }),
    ]
  );
  const filterBarEl = createNode(doc, "div", { id: "filterBar", className: "filt", hidden: true }, [
    filterBtn,
  ]);
  boardEl.appendChild(filterBarEl);

  const nextLabelEl = createNode(doc, "span");
  const nextIconSvg = createSvgUse(doc, "arrow", 17);
  const nextIconUse = nextIconSvg.querySelector("use");
  const nextBtn = createNode(
    doc,
    "button",
    {
      type: "button",
      className: "button primary",
      id: "next",
      "aria-describedby": "explain",
    },
    [nextLabelEl, nextIconSvg]
  );
  const backDesignBtn = createNode(doc, "button", {
    type: "button",
    className: "ghost",
    id: "backDesign",
    hidden: true,
    text: copy.backToDesign,
  });
  actionsEl.replaceChild(nextBtn, ctaLink);
  actionsEl.insertBefore(backDesignBtn, noteEl);

  let state = restoreHandoffState(win);

  const renderDemo = ({ shouldAnnounce = false } = {}) => {
    const view = deriveDemoView(state);
    const phaseCopy = copy.phases[view.phaseKey];

    preview.dataset.state = view.visualState;
    for (let i = 0; i < progressItems.length; i += 1) {
      progressItems[i].classList.toggle("on", i < view.progressLit);
    }

    viewsEl.hidden = !view.showViews;
    beforeBtn.setAttribute("aria-pressed", String(state.view === "before"));
    afterBtn.setAttribute("aria-pressed", String(state.view === "preview"));

    filterBarEl.hidden = !view.showFilter;
    filterBtn.setAttribute("aria-checked", String(view.filterChecked));

    const counterText = `${view.count}${copy.counterSuffix}`;
    counterEl.textContent = counterText;

    clearChildren(tasksEl);
    if (view.isEmpty) {
      tasksEl.appendChild(
        createNode(doc, "li", { className: "empty" }, [
          createSvgUse(doc, "check", 25),
          createNode(doc, "span", { text: copy.emptyText }),
        ])
      );
    } else {
      for (const taskId of view.visibleIds) {
        const done = state.tasks[taskId];
        const taskKey = DEMO_TASKS[taskId].id;
        const boxEl = createNode(
          doc,
          "span",
          { className: "box", "aria-hidden": "true" },
          done ? [createSvgUse(doc, "check", 14)] : []
        );
        const labelEl = createNode(doc, "span", { className: "label", text: copy.tasks[taskKey] });
        const itemClass = done ? "task completed" : "task";

        let rowEl;
        if (view.interactiveTasks) {
          rowEl = createNode(
            doc,
            "button",
            {
              type: "button",
              className: itemClass,
              role: "checkbox",
              "aria-checked": String(done),
              "data-task": String(taskId),
            },
            [boxEl, labelEl]
          );
        } else {
          rowEl = createNode(doc, "div", { className: itemClass }, [
            boxEl,
            labelEl,
            createNode(doc, "span", {
              className: "sr",
              text: done ? copy.completedLabel : copy.openLabel,
            }),
          ]);
        }
        tasksEl.appendChild(createNode(doc, "li", {}, [rowEl]));
      }
    }

    const explainText = pickExplain(phaseCopy, view.explainVariant);
    const ctaText = pickCta(phaseCopy, view.ctaVariant);
    const noteText = pickNote(phaseCopy, view.noteVariant);

    numEl.textContent = view.stepLabel;
    stepEl.textContent = phaseCopy.title;
    explainEl.textContent = explainText;
    nextLabelEl.textContent = ctaText;
    if (nextIconUse) nextIconUse.setAttribute("href", `#${view.ctaIcon}`);
    noteEl.textContent = noteText;
    backDesignBtn.hidden = !view.canReturnToDesign;

    if (shouldAnnounce) {
      const visibleText = `${view.visibleIds.length}${copy.visibleSuffix}`;
      const parts = [`${view.stepLabel} ${phaseCopy.title}`, explainText];
      if (state.verdict === "request_changes") {
        parts.push(noteText);
      }
      parts.push(counterText, visibleText);
      const docLang = doc.documentElement?.getAttribute?.("lang") || doc.documentElement?.lang || "en";
      announce(formatAnnouncement(parts, docLang));
    }
  };

  renderDemo({ shouldAnnounce: false });

  nextBtn.addEventListener("click", () => {
    state = reduceDemo(state, { type: "advance" });
    renderDemo({ shouldAnnounce: true });
    nextBtn.focus({ preventScroll: true });
    preview.scrollIntoView?.({ block: "nearest" });
  });

  backDesignBtn.addEventListener("click", () => {
    state = reduceDemo(state, { type: "returnToDesign" });
    renderDemo({ shouldAnnounce: true });
    afterBtn.focus({ preventScroll: true });
  });

  restartBtn.addEventListener("click", () => {
    state = reduceDemo(state, { type: "reset" });
    renderDemo({ shouldAnnounce: true });
  });

  beforeBtn.addEventListener("click", () => {
    state = reduceDemo(state, { type: "setView", view: "before" });
    renderDemo({ shouldAnnounce: true });
  });

  afterBtn.addEventListener("click", () => {
    state = reduceDemo(state, { type: "setView", view: "preview" });
    renderDemo({ shouldAnnounce: true });
  });

  filterBtn.addEventListener("click", () => {
    state = reduceDemo(state, { type: "toggleFilter" });
    renderDemo({ shouldAnnounce: true });
  });

  tasksEl.addEventListener("click", (event) => {
    const btn = event.target?.closest?.("button[data-task]");
    if (!btn) return;
    const rawId = btn.dataset?.task ?? btn.getAttribute("data-task");
    const taskId = Number(rawId);
    if (!Number.isInteger(taskId)) return;

    const visibleBefore = visibleTaskIds(state);
    const pos = visibleBefore.indexOf(taskId);

    state = reduceDemo(state, { type: "toggleTask", taskId });
    renderDemo({ shouldAnnounce: true });

    const buttons = [...tasksEl.querySelectorAll("button[data-task]")];
    const sameBtn = buttons.find(
      (node) => Number(node.dataset?.task ?? node.getAttribute("data-task")) === taskId
    );
    const focusTarget = sameBtn || buttons[pos] || buttons[buttons.length - 1] || filterBtn;
    focusTarget?.focus({ preventScroll: true });
  });

  const langLinks = collectLangLinks(doc).map((link) => ({
    link,
    baseHref: link.getAttribute("href") || "/",
  }));

  if (langLinks.length > 0) {
    win.addEventListener?.("pageshow", () => {
      for (const entry of langLinks) {
        entry.link.setAttribute("href", entry.baseHref);
      }
    });

    for (const { link, baseHref } of langLinks) {
      link.addEventListener("click", (event) => {
        if (link.getAttribute("aria-current") === "page") {
          event.preventDefault?.();
          const langMenu = doc.getElementById("langMenu");
          if (langMenu && langMenu.open) {
            langMenu.open = false;
          }
          return;
        }
        if (
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          (typeof event.button === "number" && event.button !== 0)
        ) {
          link.setAttribute("href", baseHref);
          return;
        }
        const serialized = serializeState(state);
        const saved = writeStorage(win, "sessionStorage", DEMO_HANDOFF_KEY, serialized);
        link.setAttribute("href", saved ? baseHref : appendDemoParam(baseHref, serialized));
      });
    }
  }
}

export function initApp(doc = document, win = window) {
  const root = doc.documentElement;
  const live = doc.getElementById("live");
  const announce = (text) => {
    if (live) live.textContent = text;
  };

  const langMenu = doc.getElementById("langMenu");
  if (langMenu) {
    const langSummary = langMenu.querySelector("summary");
    doc.addEventListener?.("keydown", (event) => {
      if (event.key === "Escape" && langMenu.open) {
        langMenu.open = false;
        langSummary?.focus?.({ preventScroll: true });
      }
    });
    doc.addEventListener?.("click", (event) => {
      if (langMenu.open && !langMenu.contains?.(event.target)) {
        langMenu.open = false;
      }
    });
  }

  const themeBtn = doc.getElementById("theme");
  const syncTheme = (shouldAnnounce = false) => {
    if (!themeBtn) return;
    const isDark = root.classList.contains("dark");
    const label = isDark ? themeBtn.dataset.lightLabel : themeBtn.dataset.darkLabel;
    const use = themeBtn.querySelector("use");
    if (use) use.setAttribute("href", isDark ? "#sun" : "#moon");
    if (label) {
      themeBtn.setAttribute("aria-label", label);
      themeBtn.title = label;
    }
    themeBtn.setAttribute("aria-pressed", String(isDark));
    if (shouldAnnounce) {
      const msg = isDark ? themeBtn.dataset.switchedDark : themeBtn.dataset.switchedLight;
      if (msg) announce(msg);
    }
  };

  if (themeBtn) {
    syncTheme(false);
    themeBtn.addEventListener("click", () => {
      const isDark = root.classList.toggle("dark");
      writeStorage(win, "localStorage", THEME_KEY, isDark ? "dark" : "light");
      syncTheme(true);
    });
  }

  const setupSection = doc.getElementById("setup");
  const copyLabel = setupSection?.dataset.copyLabel || "Copy";
  const copiedLabel = setupSection?.dataset.copiedLabel || "Copied";
  const manualLabel = setupSection?.dataset.copyManualLabel || "Selected. Copy manually.";
  const timers = new WeakMap();

  const renderCopyButton = (btn, iconName, text, ariaLabel, state) => {
    const svg = btn.querySelector("svg");
    const use = btn.querySelector("use");
    const span = btn.querySelector("span");
    if (svg) svg.hidden = !iconName;
    if (use && iconName) use.setAttribute("href", `#${iconName}`);
    if (span) {
      span.textContent = text;
    } else {
      btn.textContent = text;
    }
    btn.setAttribute("aria-label", ariaLabel);
    if (state) {
      btn.dataset.copyState = state;
    } else {
      delete btn.dataset.copyState;
    }
  };

  const resetCopyButton = (btn) => {
    if (!btn) return;
    const activeTimer = timers.get(btn);
    if (activeTimer) {
      win.clearTimeout(activeTimer);
      timers.delete(btn);
    }
    renderCopyButton(btn, "copy", copyLabel, btn.dataset.defaultAria || copyLabel, null);
  };

  const selectCode = (codeEl) => {
    const range = doc.createRange();
    range.selectNodeContents(codeEl);
    const selection = win.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
    return selection;
  };

  const runtimesGroup = doc.getElementById("runtimes");
  const runtimeButtons = runtimesGroup
    ? [...runtimesGroup.querySelectorAll("button[data-runtime]")]
    : [];
  const initCode = doc.getElementById("init");
  const skillDirCode = doc.getElementById("skillDir");
  const agentName = doc.getElementById("agent");
  const initCopyBtn = doc.querySelector('button[data-copy="init"]');

  const selectRuntime = (btn, { persist = true, shouldAnnounce = true } = {}) => {
    for (const node of runtimeButtons) {
      node.setAttribute("aria-pressed", String(node === btn));
    }
    if (initCode && btn.dataset.command) {
      initCode.textContent = btn.dataset.command;
    }
    if (skillDirCode && btn.dataset.skillDir) {
      skillDirCode.textContent = btn.dataset.skillDir;
    }
    if (agentName && btn.dataset.label) {
      agentName.textContent = btn.dataset.label;
    }
    resetCopyButton(initCopyBtn);
    if (persist && btn.dataset.runtime) {
      writeStorage(win, "sessionStorage", RUNTIME_KEY, btn.dataset.runtime);
    }
    if (shouldAnnounce && btn.dataset.command) {
      announce(`${btn.dataset.label || ""}: ${btn.dataset.command}`);
    }
  };

  if (runtimeButtons.length > 0) {
    const savedRuntime = readStorage(win, "sessionStorage", RUNTIME_KEY);
    if (savedRuntime) {
      const savedBtn = runtimeButtons.find((btn) => btn.dataset.runtime === savedRuntime);
      if (savedBtn) {
        selectRuntime(savedBtn, { persist: false, shouldAnnounce: false });
      }
    }

    for (const btn of runtimeButtons) {
      btn.addEventListener("click", () => {
        selectRuntime(btn, { persist: true, shouldAnnounce: true });
      });
    }

    runtimesGroup.addEventListener("keydown", (event) => {
      const idx = runtimeButtons.indexOf(doc.activeElement);
      if (idx === -1) return;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        event.preventDefault();
        runtimeButtons[(idx + 1) % runtimeButtons.length].focus();
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault();
        runtimeButtons[(idx - 1 + runtimeButtons.length) % runtimeButtons.length].focus();
      }
    });
  }

  const copyButtons = [...doc.querySelectorAll("button[data-copy]")];
  for (const btn of copyButtons) {
    btn.addEventListener("click", async () => {
      const targetId = btn.dataset.copy;
      const codeEl = targetId ? doc.getElementById(targetId) : null;
      if (!codeEl) return;

      const text = codeEl.textContent || "";
      let state = "manual";

      if (win.navigator?.clipboard && typeof win.navigator.clipboard.writeText === "function") {
        try {
          await win.navigator.clipboard.writeText(text);
          state = "copied";
        } catch {
          selectCode(codeEl);
          state = "manual";
        }
      } else {
        const selection = selectCode(codeEl);
        let ok = false;
        try {
          ok = Boolean(doc.execCommand && doc.execCommand("copy"));
        } catch {
          ok = false;
        }
        if (ok) {
          selection?.removeAllRanges();
          state = "copied";
        } else {
          state = "manual";
        }
      }

      const activeTimer = timers.get(btn);
      if (activeTimer) win.clearTimeout(activeTimer);

      const message = state === "copied" ? copiedLabel : manualLabel;
      renderCopyButton(btn, state === "copied" ? "check" : null, message, message, state);
      announce(message);

      const timerId = win.setTimeout(() => resetCopyButton(btn), RESET_DELAY_MS);
      timers.set(btn, timerId);
    });
  }

  mountDemo(doc, win, announce);
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  initApp(document, window);
}
