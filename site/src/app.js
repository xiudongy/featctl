const THEME_KEY = "featctl-theme";
const RUNTIME_KEY = "featctl-runtime";
const RESET_DELAY_MS = 2400;

function readStorage(storage, key) {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(storage, key, value) {
  try {
    storage.setItem(key, value);
  } catch {
    return;
  }
}

export function initApp(doc = document, win = window) {
  const root = doc.documentElement;
  const live = doc.getElementById("live");
  const announce = (text) => {
    if (live) live.textContent = text;
  };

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
      writeStorage(win.localStorage, THEME_KEY, isDark ? "dark" : "light");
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
      writeStorage(win.sessionStorage, RUNTIME_KEY, btn.dataset.runtime);
    }
    if (shouldAnnounce && btn.dataset.command) {
      announce(`${btn.dataset.label || ""}: ${btn.dataset.command}`);
    }
  };

  if (runtimeButtons.length > 0) {
    const savedRuntime = readStorage(win.sessionStorage, RUNTIME_KEY);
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
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  initApp(document, window);
}
