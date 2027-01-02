import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { DEMO_TASKS } from "../src/demo.js";
import { REQUIREMENTS, VERSION } from "../src/facts.js";
import {
  DEFAULT_SITE_ORIGIN,
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  escapeHtml,
  normalizeSiteOrigin,
} from "../src/head.js";
import { LANGS, X_DEFAULT_LOCALE, getLang, home } from "../src/langs.js";

export { DEFAULT_SITE_ORIGIN, OG_IMAGE_HEIGHT, OG_IMAGE_WIDTH } from "../src/head.js";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SITE_DIR = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function resolveSiteConfig({ env = process.env, siteOrigin, siteEnv, preview } = {}) {
  const rawEnv = String(siteEnv ?? env?.SITE_ENV ?? "").trim().toLowerCase();
  if (rawEnv !== "" && rawEnv !== "production" && rawEnv !== "preview") {
    throw new RangeError(`Invalid SITE_ENV: ${rawEnv} (expected "production" or "preview")`);
  }

  let isPreview;
  if (typeof preview === "boolean") {
    isPreview = preview;
  } else if (rawEnv === "preview") {
    isPreview = true;
  } else if (rawEnv === "production") {
    isPreview = false;
  } else {
    const rawPreview = String(env?.PREVIEW ?? "").trim().toLowerCase();
    isPreview = rawPreview === "1" || rawPreview === "true";
  }

  const rawOrigin = siteOrigin ?? (env?.SITE_ORIGIN || DEFAULT_SITE_ORIGIN);
  const origin = normalizeSiteOrigin(rawOrigin);

  return Object.freeze({
    origin,
    siteEnv: isPreview ? "preview" : "production",
    preview: isPreview,
  });
}

export function renderSitemap(origin = DEFAULT_SITE_ORIGIN) {
  const siteOrigin = normalizeSiteOrigin(origin);
  const alternates = [
    ...LANGS.map(
      (alt) =>
        `    <xhtml:link rel="alternate" hreflang="${escapeHtml(alt.html)}" href="${escapeHtml(`${siteOrigin}${home(alt.code)}`)}"/>`
    ),
    `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeHtml(`${siteOrigin}${home(X_DEFAULT_LOCALE)}`)}"/>`,
  ].join("\n");

  const urls = LANGS.map(
    (lang) =>
      `  <url>\n    <loc>${escapeHtml(`${siteOrigin}${home(lang.code)}`)}</loc>\n${alternates}\n  </url>`
  ).join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`;
}

export function renderRobots({ origin = DEFAULT_SITE_ORIGIN, preview = false } = {}) {
  const siteOrigin = normalizeSiteOrigin(origin);
  if (preview) {
    return "User-agent: *\nDisallow: /\n";
  }
  return `User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin}/sitemap.xml\n`;
}

export function parsePngDimensions(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 24) {
    throw new Error(`Invalid PNG: buffer too short (${buf.length} bytes)`);
  }
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG: bad signature");
  }
  const ihdrLength = buf.readUInt32BE(8);
  const chunkType = buf.subarray(12, 16).toString("ascii");
  if (ihdrLength !== 13 || chunkType !== "IHDR") {
    throw new Error(`Invalid PNG: expected 13-byte IHDR chunk, found ${chunkType} (${ihdrLength})`);
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  return { width, height };
}

export function renderOgHtml(copy, langInput) {
  const lang = typeof langInput === "string" ? getLang(langInput) : getLang(langInput?.code);
  const maxLineLen = Math.max(copy.hero.titleLine1.length, copy.hero.titleLine2.length);
  const isCompactHeadline =
    lang.script === "latin" || lang.script === "cyrillic" || maxLineLen > 18;
  const h1Size =
    lang.script === "cyrillic"
      ? "36px"
      : isCompactHeadline && maxLineLen >= 26
        ? "40px"
        : isCompactHeadline
          ? "46px"
          : "52px";
  const h1Leading = isCompactHeadline ? "1.14" : "1.22";

  const taskRows = DEMO_TASKS.map(({ id }) => {
    const label = escapeHtml(copy.preview.tasks[id]);
    return `<li class="task"><span class="box"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg></span><span class="label">${label}</span></li>`;
  }).join("");

  return `<!doctype html>
<html lang="${escapeHtml(lang.html)}">
<head>
<meta charset="utf-8">
<style>
  :root {
    --paper: #fdfcfb;
    --white: #ffffff;
    --ink: #161719;
    --muted: #5e6066;
    --rule: #cbcbd0;
    --line: #e4e4e7;
    --wash: #f5f4f2;
    --blue: #344cc1;
    --blueText: #2c41a8;
    --blueLight: #f0f3ff;
    --grid: #c7cfea;
    --good: #14683d;
    --goodLight: #eef9f1;
    --bad: #aa331a;
    --badLight: #fff1eb;
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${OG_IMAGE_WIDTH}px;
    height: ${OG_IMAGE_HEIGHT}px;
    overflow: hidden;
    background: var(--paper);
    color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "PingFang TC", "Hiragino Sans", "Apple SD Gothic Neo", "Segoe UI", system-ui, sans-serif;
  }
  .frame {
    width: 100%;
    height: 100%;
    display: grid;
    grid-template-columns: 1.08fr 0.92fr;
    border: 1px solid var(--rule);
  }
  .left {
    padding: 52px 54px 46px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    border-right: 1px solid var(--rule);
    background: var(--paper);
  }
  .brandRow {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    color: var(--blueText);
    font: 600 18px/1 var(--mono);
    letter-spacing: 0.01em;
  }
  .eyebrow:before {
    content: "";
    width: 28px;
    height: 3px;
    background: var(--blue);
    display: inline-block;
  }
  .mark {
    width: 30px;
    height: 30px;
    color: var(--blue);
  }
  .copy {
    display: flex;
    flex-direction: column;
    gap: 22px;
    margin-block: auto;
  }
  h1 {
    font-size: ${h1Size};
    line-height: ${h1Leading};
    letter-spacing: -0.025em;
    font-weight: 650;
  }
  h1 span {
    display: block;
  }
  .desc {
    font-size: 21px;
    line-height: 1.5;
    color: var(--muted);
    max-width: 520px;
  }
  .metaBar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-top: 22px;
    border-top: 1px solid var(--line);
    font: 500 16px/1 var(--mono);
    color: var(--muted);
  }
  .metaBar .lang {
    color: var(--blueText);
  }
  .right {
    background-color: var(--blueLight);
    background-image: radial-gradient(var(--grid) 1.15px, transparent 1.25px);
    background-size: 16px 16px;
    background-position: center;
    padding: 46px 42px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .card {
    width: 100%;
    background: var(--white);
    border: 1px solid var(--rule);
    border-radius: 10px;
    box-shadow: 0 12px 28px rgba(20, 28, 69, 0.1), 0 2px 4px rgba(20, 28, 69, 0.06);
    overflow: hidden;
  }
  .cardHead {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 18px 22px;
    background: var(--goodLight);
    border-bottom: 1px solid var(--line);
  }
  .cardTitle {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 20px;
    font-weight: 600;
  }
  .cardTitle svg {
    color: var(--blue);
    flex: none;
  }
  .count {
    font-size: 17px;
    font-weight: 650;
    color: var(--good);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .tasks {
    list-style: none;
    padding: 4px 22px;
  }
  .task {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 15px 0;
    font-size: 18px;
    color: var(--muted);
  }
  .task + .task {
    border-top: 1px solid var(--line);
  }
  .box {
    width: 22px;
    height: 22px;
    border-radius: 5px;
    border: 1.5px solid var(--rule);
    background: var(--wash);
    color: var(--good);
    display: grid;
    place-items: center;
    flex: none;
  }
  .label {
    text-decoration: line-through;
  }
  .pills {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 22px;
    background: var(--wash);
    border-top: 1px solid var(--line);
    font: 600 14px/1 var(--mono);
  }
  .pill {
    padding: 7px 11px;
    border-radius: 5px;
    border: 1px solid var(--rule);
  }
  .pill.bad {
    background: var(--badLight);
    color: var(--bad);
    border-color: #f2c4b6;
  }
  .pill.good {
    background: var(--goodLight);
    color: var(--good);
    border-color: #b7dfc5;
  }
  .arrow {
    color: var(--muted);
    font-size: 16px;
  }
</style>
</head>
<body>
  <div class="frame">
    <div class="left">
      <div class="brandRow">
        <span class="eyebrow">featctl v${escapeHtml(VERSION)}</span>
        <svg class="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square">
          <path d="M8 3H3v18h5M16 3h5v18h-5M8 12h8M12 8v8"/>
        </svg>
      </div>
      <div class="copy">
        <h1><span>${escapeHtml(copy.hero.titleLine1)}</span><span>${escapeHtml(copy.hero.titleLine2)}</span></h1>
        <p class="desc">${escapeHtml(copy.meta.description)}</p>
      </div>
      <div class="metaBar">
        <span>CLI · Skill · ${escapeHtml(REQUIREMENTS.license)}</span>
        <span class="lang">${escapeHtml(lang.name)}</span>
      </div>
    </div>
    <div class="right">
      <div class="card">
        <div class="cardHead">
          <div class="cardTitle">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v5m8-5v5M3 10h18M8 15h3"/>
            </svg>
            <span>${escapeHtml(copy.preview.listTitle)}</span>
          </div>
          <span class="count">0${escapeHtml(copy.preview.counterSuffix)}</span>
        </div>
        <ul class="tasks">${taskRows}</ul>
        <div class="pills">
          <span class="pill bad">request_changes</span>
          <span class="arrow">→</span>
          <span class="pill good">approve</span>
        </div>
      </div>
    </div>
  </div>
</body>
</html>
`;
}

function waitForDevToolsPort(child, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let stderrBuf = "";
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome DevTools port.\n${stderrBuf}`));
    }, timeoutMs);

    const onData = (chunk) => {
      stderrBuf += chunk.toString("utf8");
      const match = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) {
        clearTimeout(timer);
        child.stderr.off("data", onData);
        child.off("exit", onExit);
        resolve(Number(match[1]));
      }
    };

    const onExit = (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited before DevTools ready (code=${code}, signal=${signal}).\n${stderrBuf}`));
    };

    child.stderr.on("data", onData);
    child.once("exit", onExit);
  });
}

function openCdpSession(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();

    ws.addEventListener("open", () => {
      resolve({
        send(method, params = {}) {
          const id = nextId++;
          return new Promise((res, rej) => {
            pending.set(id, { res, rej });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close() {
          try {
            ws.close();
          } catch {}
        },
      });
    });

    ws.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (typeof msg.id === "number" && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) {
          rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        } else {
          res(msg.result);
        }
      }
    });

    ws.addEventListener("error", (err) => {
      reject(new Error(`CDP WebSocket error: ${err?.message || "connection failed"}`));
    });

    ws.addEventListener("close", () => {
      for (const { rej } of pending.values()) {
        rej(new Error("CDP WebSocket closed before response"));
      }
      pending.clear();
    });
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  const timeout = new Promise((resolve) => setTimeout(() => resolve("timeout"), 2500));
  const outcome = await Promise.race([exited, timeout]);
  if (outcome === "timeout" && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}

export async function generateOgImages({
  contentDir = path.join(SITE_DIR, "content"),
  ogDir = path.join(SITE_DIR, "public", "og"),
  only = [],
} = {}) {
  const targets = only.length > 0 ? only.map((code) => getLang(code)) : [...LANGS];
  const chromeBin = process.env.CHROME_BIN || DEFAULT_CHROME_BIN;
  if (!fs.existsSync(chromeBin)) {
    throw new Error(`Chrome binary not found at ${chromeBin}. Set CHROME_BIN to override.`);
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-og-chrome-"));
  const chromeArgs = [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-extensions",
    "--hide-scrollbars",
    `--window-size=${OG_IMAGE_WIDTH},${OG_IMAGE_HEIGHT}`,
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ];

  const child = spawn(chromeBin, chromeArgs, { stdio: ["ignore", "ignore", "pipe"] });
  let cdp = null;

  const cleanupSync = () => {
    try {
      child.kill("SIGKILL");
    } catch {}
    fs.rmSync(userDataDir, { recursive: true, force: true });
  };
  const onSignal = () => {
    cleanupSync();
    process.exit(130);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const generated = [];
  try {
    const port = await waitForDevToolsPort(child);
    let listRes = await fetch(`http://127.0.0.1:${port}/json/list`);
    let pages = await listRes.json();
    let pageTarget = pages.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!pageTarget) {
      const createRes = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
      pageTarget = await createRes.json();
    }
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error("Unable to locate Chrome page DevTools WebSocket target");
    }

    cdp = await openCdpSession(pageTarget.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: OG_IMAGE_WIDTH,
      height: OG_IMAGE_HEIGHT,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const frameTree = await cdp.send("Page.getFrameTree");
    const frameId = frameTree.frameTree.frame.id;

    fs.mkdirSync(ogDir, { recursive: true });

    for (const lang of targets) {
      const copyPath = path.join(contentDir, `${lang.code}.json`);
      const copy = JSON.parse(fs.readFileSync(copyPath, "utf8"));
      const html = renderOgHtml(copy, lang);

      await cdp.send("Page.setDocumentContent", { frameId, html });
      await cdp.send("Runtime.evaluate", {
        expression:
          "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
        awaitPromise: true,
      });
      const { data } = await cdp.send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });

      const pngBuffer = Buffer.from(data, "base64");
      const dims = parsePngDimensions(pngBuffer);
      if (dims.width !== OG_IMAGE_WIDTH || dims.height !== OG_IMAGE_HEIGHT) {
        throw new Error(
          `Generated OG image for ${lang.code} has dimensions ${dims.width}x${dims.height} (expected ${OG_IMAGE_WIDTH}x${OG_IMAGE_HEIGHT})`
        );
      }

      const outPath = path.join(ogDir, `${lang.code}.png`);
      fs.writeFileSync(outPath, pngBuffer);
      generated.push({ code: lang.code, path: outPath, bytes: pngBuffer.length, ...dims });
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    cdp?.close();
    await stopChild(child);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }

  return generated;
}

function isMainModule() {
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isMainModule()) {
  const only = process.argv.slice(2);
  const generated = await generateOgImages({ only });
  for (const item of generated) {
    console.log(`Generated ${item.path} (${item.width}x${item.height}, ${item.bytes} B)`);
  }
}
