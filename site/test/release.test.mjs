import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { pathToFileURL } from "node:url";

import { SITE_DIR, buildSite, renderHeaders } from "../scripts/build.mjs";
import {
  FORBIDDEN_PAID_BINDINGS,
  FORBIDDEN_SIBLING_HOSTS,
  PROD_HOST,
  RELEASE_TARGETS,
  buildRollbackCommand,
  buildVerifyEnv,
  defaultExec,
  extractLatestVersionId,
  isWorkerNotFoundError,
  parseJsonc,
  parseReleaseArgs,
  runRelease,
  runSiteVerify,
  stripJsoncComments,
  validateReleaseBundle,
  validateReleaseOrigin,
  validateWranglerConfig,
} from "../scripts/release.mjs";

const PREVIEW_ORIGIN = "https://featctl-site-preview.workers.dev";
const RELEASE_SCRIPT = path.join(SITE_DIR, "scripts", "release.mjs");

function readConfig(fileName) {
  return parseJsonc(fs.readFileSync(path.join(SITE_DIR, fileName), "utf8"), fileName);
}

function makeTempProdBundle() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-rel-prod-"));
  buildSite({ outDir: dir, siteEnv: "production", siteOrigin: `https://${PROD_HOST}` });
  return dir;
}

function makeTempPreviewBundle() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-rel-preview-"));
  buildSite({ outDir: dir, siteEnv: "preview", siteOrigin: PREVIEW_ORIGIN });
  return dir;
}

test("RELEASE_TARGETS, FORBIDDEN_SIBLING_HOSTS, and FORBIDDEN_PAID_BINDINGS are frozen", () => {
  assert.equal(PROD_HOST, "feat.xiaoxiaodong.ai");
  assert.ok(Object.isFrozen(RELEASE_TARGETS));
  assert.ok(Object.isFrozen(RELEASE_TARGETS.preview));
  assert.ok(Object.isFrozen(RELEASE_TARGETS.prod));
  assert.ok(Object.isFrozen(FORBIDDEN_SIBLING_HOSTS));
  assert.ok(Object.isFrozen(FORBIDDEN_PAID_BINDINGS));
  assert.ok(FORBIDDEN_SIBLING_HOSTS.includes("fix.xiaoxiaodong.ai"));
  for (const key of ["main", "kv_namespaces", "d1_databases", "r2_buckets", "analytics_engine_datasets"]) {
    assert.ok(FORBIDDEN_PAID_BINDINGS.includes(key));
  }
});

test("real wrangler.preview.jsonc and wrangler.jsonc validate for their targets and fail when swapped", () => {
  const previewCfg = readConfig("wrangler.preview.jsonc");
  const prodCfg = readConfig("wrangler.jsonc");

  const previewResult = validateWranglerConfig("preview", previewCfg, "wrangler.preview.jsonc");
  assert.equal(previewResult.ok, true);
  assert.equal(previewResult.workerName, "featctl-site-preview");

  const prodResult = validateWranglerConfig("prod", prodCfg, "wrangler.jsonc");
  assert.equal(prodResult.ok, true);
  assert.equal(prodResult.workerName, "featctl-site");

  assert.throws(
    () => validateWranglerConfig("prod", previewCfg, "wrangler.preview.jsonc"),
    /Invalid wrangler config/
  );
  assert.throws(
    () => validateWranglerConfig("preview", prodCfg, "wrangler.jsonc"),
    /Invalid wrangler config/
  );
});

test("stripJsoncComments and parseJsonc strip comments while preserving // and /* inside strings", () => {
  const sample = `
  // leading line comment
  {
    /* block comment
       spanning multiple lines */
    "url": "https://feat.xiaoxiaodong.ai//path",
    "blockInString": "/* keep me */",
    "escapedQuote": "say \\"hi\\" // still in string",
    "escapedSlash": "C:\\\\path\\\\", // trailing comment after escaped backslash
    "ok": true
  }
  `;

  const parsed = parseJsonc(sample, "sample.jsonc");
  assert.deepEqual(parsed, {
    url: "https://feat.xiaoxiaodong.ai//path",
    blockInString: "/* keep me */",
    escapedQuote: 'say "hi" // still in string',
    escapedSlash: "C:\\path\\",
    ok: true,
  });

  assert.equal(stripJsoncComments('{"a":"http://x"} // end').trim(), '{"a":"http://x"}');
  assert.throws(() => stripJsoncComments("/* unterminated"), /Unterminated block comment/);
  assert.throws(() => parseJsonc("{bad json}", "broken.jsonc"), /Failed to parse broken\.jsonc/);
});

test("validateReleaseOrigin enforces strict production and preview host boundaries", () => {
  assert.equal(validateReleaseOrigin("prod", "https://feat.xiaoxiaodong.ai/"), "https://feat.xiaoxiaodong.ai");
  assert.equal(validateReleaseOrigin("preview", `${PREVIEW_ORIGIN}/`), PREVIEW_ORIGIN);
  assert.equal(
    validateReleaseOrigin("preview", "https://featctl-site-preview.myaccount.workers.dev"),
    "https://featctl-site-preview.myaccount.workers.dev"
  );

  for (const badProd of [
    "http://feat.xiaoxiaodong.ai",
    "http://localhost:8787",
    "https://fix.xiaoxiaodong.ai",
    "https://sub.fix.xiaoxiaodong.ai",
    "https://featctl-site-preview.workers.dev",
    "https://evil.example",
    "https://www.feat.xiaoxiaodong.ai",
    "https://feat.xiaoxiaodong.ai/en",
    "https://feat.xiaoxiaodong.ai:8443",
  ]) {
    assert.throws(
      () => validateReleaseOrigin("prod", badProd),
      RangeError,
      `Expected prod origin rejection for ${badProd}`
    );
  }

  for (const badPreview of [
    "https://feat.xiaoxiaodong.ai",
    "https://sub.feat.xiaoxiaodong.ai",
    "https://fix.xiaoxiaodong.ai",
    "https://xiaoxiaodong.ai",
    "https://vip.xiaoxiaodong.ai",
    "https://workers.dev",
    "https://evil.example",
    "http://localhost:4173",
    "https://127.0.0.1",
    "https://localhost",
    "https://intranet",
    "https://featctl-site-preview.workers.dev:8443",
  ]) {
    assert.throws(
      () => validateReleaseOrigin("preview", badPreview),
      RangeError,
      `Expected preview origin rejection for ${badPreview}`
    );
  }
});

test("validateWranglerConfig rejects misconfigured preview and production configs and paid bindings", () => {
  const basePreview = readConfig("wrangler.preview.jsonc");
  const baseProd = readConfig("wrangler.jsonc");

  const previewCases = [
    {
      label: "preview with custom_domain route",
      cfg: { ...basePreview, routes: [{ pattern: PROD_HOST, custom_domain: true }] },
      re: /must not declare routes/,
    },
    {
      label: "preview with workers_dev false",
      cfg: { ...basePreview, workers_dev: false },
      re: /workers_dev: true/,
    },
    {
      label: "preview with wrong worker name",
      cfg: { ...basePreview, name: "featctl-site" },
      re: /expected "featctl-site-preview"/,
    },
    {
      label: "preview with fixctl worker name",
      cfg: { ...basePreview, name: "fixctl-site-preview" },
      re: /isolated from fixctl/,
    },
    {
      label: "preview with node_modules $schema",
      cfg: { ...basePreview, $schema: "./node_modules/wrangler/config-schema.json" },
      re: /node_modules/,
    },
    {
      label: "preview with nested env",
      cfg: { ...basePreview, env: { sneak: { routes: [{ pattern: PROD_HOST, custom_domain: true }] } } },
      re: /nested "env" overrides are not allowed/,
    },
  ];
  for (const tc of previewCases) {
    assert.throws(
      () => validateWranglerConfig("preview", tc.cfg, tc.label),
      tc.re,
      `Expected preview rejection: ${tc.label}`
    );
  }

  const prodCases = [
    {
      label: "prod missing routes",
      cfg: { ...baseProd, routes: [] },
      re: /exactly one custom_domain route/,
    },
    {
      label: "prod with workers_dev true",
      cfg: { ...baseProd, workers_dev: true },
      re: /workers_dev: false/,
    },
    {
      label: "prod with sibling fix.xiaoxiaodong.ai route",
      cfg: { ...baseProd, routes: [{ pattern: "fix.xiaoxiaodong.ai", custom_domain: true }] },
      re: /fix\.xiaoxiaodong\.ai/,
    },
    {
      label: "prod with extra route",
      cfg: {
        ...baseProd,
        routes: [
          { pattern: PROD_HOST, custom_domain: true },
          { pattern: "fix.xiaoxiaodong.ai", custom_domain: true },
        ],
      },
      re: /exactly one custom_domain route/,
    },
    {
      label: "prod with legacy route key",
      cfg: { ...baseProd, route: PROD_HOST },
      re: /legacy "route"/,
    },
    {
      label: "prod with nested env",
      cfg: { ...baseProd, env: { staging: { workers_dev: true } } },
      re: /nested "env" overrides are not allowed/,
    },
    {
      label: "prod with main entrypoint",
      cfg: { ...baseProd, main: "src/worker.js" },
      re: /forbidden binding or Worker entry "main"/,
    },
    {
      label: "prod with kv_namespaces",
      cfg: { ...baseProd, kv_namespaces: [{ binding: "KV", id: "abc" }] },
      re: /forbidden binding or Worker entry "kv_namespaces"/,
    },
    {
      label: "prod with d1_databases",
      cfg: { ...baseProd, d1_databases: [{ binding: "DB", database_name: "d", database_id: "1" }] },
      re: /forbidden binding or Worker entry "d1_databases"/,
    },
    {
      label: "prod with r2_buckets",
      cfg: { ...baseProd, r2_buckets: [{ binding: "B", bucket_name: "b" }] },
      re: /forbidden binding or Worker entry "r2_buckets"/,
    },
    {
      label: "prod with analytics_engine_datasets",
      cfg: { ...baseProd, analytics_engine_datasets: [{ binding: "AE" }] },
      re: /forbidden binding or Worker entry "analytics_engine_datasets"/,
    },
  ];
  for (const tc of prodCases) {
    assert.throws(
      () => validateWranglerConfig("prod", tc.cfg, tc.label),
      tc.re,
      `Expected prod rejection: ${tc.label}`
    );
  }
});

test("validateReleaseBundle passes clean prod and preview bundles and rejects noindex/robots/host drift", () => {
  const prodDir = makeTempProdBundle();
  const previewDir = makeTempPreviewBundle();
  try {
    const prodOk = validateReleaseBundle({
      target: "prod",
      distDir: prodDir,
      siteOrigin: `https://${PROD_HOST}`,
    });
    assert.equal(prodOk.ok, true);
    assert.equal(prodOk.fileCount, 36);

    const previewOk = validateReleaseBundle({
      target: "preview",
      distDir: previewDir,
      siteOrigin: PREVIEW_ORIGIN,
    });
    assert.equal(previewOk.ok, true);
    assert.equal(previewOk.fileCount, 36);

    const indexPath = path.join(prodDir, "index.html");
    const cleanIndex = fs.readFileSync(indexPath, "utf8");
    fs.writeFileSync(
      indexPath,
      cleanIndex.replace("<head>", '<head>\n<meta name="robots" content="noindex, nofollow">'),
      "utf8"
    );
    assert.throws(
      () => validateReleaseBundle({ target: "prod", distDir: prodDir, siteOrigin: `https://${PROD_HOST}` }),
      /must not contain noindex/
    );
    fs.writeFileSync(indexPath, cleanIndex, "utf8");

    const headersPath = path.join(prodDir, "_headers");
    const cleanProdHeaders = fs.readFileSync(headersPath, "utf8");
    fs.writeFileSync(headersPath, renderHeaders({ preview: true }), "utf8");
    assert.throws(
      () => validateReleaseBundle({ target: "prod", distDir: prodDir, siteOrigin: `https://${PROD_HOST}` }),
      /_headers.*noindex/
    );
    fs.writeFileSync(headersPath, cleanProdHeaders, "utf8");

    const robotsPath = path.join(prodDir, "robots.txt");
    const cleanProdRobots = fs.readFileSync(robotsPath, "utf8");
    fs.writeFileSync(robotsPath, "User-agent: *\nDisallow: /\n", "utf8");
    assert.throws(
      () => validateReleaseBundle({ target: "prod", distDir: prodDir, siteOrigin: `https://${PROD_HOST}` }),
      /Disallow: \//
    );
    fs.writeFileSync(robotsPath, cleanProdRobots, "utf8");

    const previewHeadersPath = path.join(previewDir, "_headers");
    const cleanPreviewHeaders = fs.readFileSync(previewHeadersPath, "utf8");
    fs.writeFileSync(previewHeadersPath, renderHeaders({ preview: false }), "utf8");
    assert.throws(
      () => validateReleaseBundle({ target: "preview", distDir: previewDir, siteOrigin: PREVIEW_ORIGIN }),
      /X-Robots-Tag: noindex, nofollow/
    );
    fs.writeFileSync(previewHeadersPath, cleanPreviewHeaders, "utf8");

    const previewRobotsPath = path.join(previewDir, "robots.txt");
    const cleanPreviewRobots = fs.readFileSync(previewRobotsPath, "utf8");
    fs.writeFileSync(previewRobotsPath, "User-agent: *\nAllow: /\n", "utf8");
    assert.throws(
      () => validateReleaseBundle({ target: "preview", distDir: previewDir, siteOrigin: PREVIEW_ORIGIN }),
      /Disallow: \//
    );
    fs.writeFileSync(previewRobotsPath, cleanPreviewRobots, "utf8");

    const previewEnPath = path.join(previewDir, "en", "index.html");
    const cleanPreviewEn = fs.readFileSync(previewEnPath, "utf8");
    fs.writeFileSync(
      previewEnPath,
      cleanPreviewEn.replace("</body>", `<p>https://${PROD_HOST}/</p></body>`),
      "utf8"
    );
    assert.throws(
      () => validateReleaseBundle({ target: "preview", distDir: previewDir, siteOrigin: PREVIEW_ORIGIN }),
      /must not reference production host feat\.xiaoxiaodong\.ai/
    );
    fs.writeFileSync(previewEnPath, cleanPreviewEn, "utf8");
  } finally {
    fs.rmSync(prodDir, { recursive: true, force: true });
    fs.rmSync(previewDir, { recursive: true, force: true });
  }
});

test("validateReleaseBundle rejects unexpected external requests, protocol-relative URLs, and stray sensitive files", () => {
  const mutations = [
    {
      label: "external script src",
      file: "en/index.html",
      mutate: (src) => src.replace("</head>", '<script src="https://cdn.example/a.js"></script></head>'),
      re: /https:\/\/cdn\.example\/a\.js/,
    },
    {
      label: "protocol-relative script src",
      file: "en/index.html",
      mutate: (src) => src.replace("</head>", '<script src="//cdn.example/a.js"></script></head>'),
      re: /protocol-relative/,
    },
    {
      label: "external img tracker",
      file: "index.html",
      mutate: (src) => src.replace("</body>", '<img src="https://tracker.example/p.gif" alt=""></body>'),
      re: /https:\/\/tracker\.example\/p\.gif/,
    },
    {
      label: "origin URL inside inline script",
      file: "index.html",
      mutate: (src) =>
        src.replace("</body>", `<script>fetch("https://${PROD_HOST}/api")</script></body>`),
      re: /<script> must not contain external URL/,
    },
    {
      label: "external fetch in app.js",
      file: "app.js",
      mutate: (src) => `${src}\nfetch("https://api.example/x");\n`,
      re: /https:\/\/api\.example\/x/,
    },
    {
      label: "external url() in site.css",
      file: "site.css",
      mutate: (src) => `${src}\n.x{background:url(https://fonts.example/a.woff2)}\n`,
      re: /https:\/\/fonts\.example\/a\.woff2/,
    },
    {
      label: "unexpected URL in _headers",
      file: "_headers",
      mutate: (src) => `${src}\n  Report-To: https://tracker.example/csp\n`,
      re: /https:\/\/tracker\.example\/csp/,
    },
    {
      label: "prod leaking workers.dev",
      file: "en/index.html",
      mutate: (src) => src.replace("</body>", "<p>featctl-site-preview.workers.dev</p></body>"),
      re: /must not reference \.workers\.dev/,
    },
    {
      label: "prod leaking fix.xiaoxiaodong.ai",
      file: "en/index.html",
      mutate: (src) => src.replace("</body>", "<p>fix.xiaoxiaodong.ai</p></body>"),
      re: /forbidden sibling host fix\.xiaoxiaodong\.ai/,
    },
  ];

  for (const tc of mutations) {
    const dir = makeTempProdBundle();
    try {
      const filePath = path.join(dir, tc.file);
      const original = fs.readFileSync(filePath, "utf8");
      fs.writeFileSync(filePath, tc.mutate(original), "utf8");
      assert.throws(
        () => validateReleaseBundle({ target: "prod", distDir: dir, siteOrigin: `https://${PROD_HOST}` }),
        tc.re,
        `Expected bundle rejection for: ${tc.label}`
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  for (const strayName of [".env", "app.js.map", "cert.pem"]) {
    const dir = makeTempProdBundle();
    try {
      fs.writeFileSync(path.join(dir, strayName), "SECRET=1\n", "utf8");
      assert.throws(
        () => validateReleaseBundle({ target: "prod", distDir: dir, siteOrigin: `https://${PROD_HOST}` }),
        /hidden or sensitive file|unexpected file extension/,
        `Expected rejection for stray file ${strayName}`
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("parseReleaseArgs, buildRollbackCommand, and extractLatestVersionId handle valid and invalid inputs", () => {
  const defaultArgs = parseReleaseArgs([], {});
  assert.equal(defaultArgs.target, "preview");
  assert.equal(defaultArgs.mode, "deploy");
  assert.equal(defaultArgs.dryRun, true);
  assert.equal(defaultArgs.origin, PREVIEW_ORIGIN);

  const envOriginArgs = parseReleaseArgs(["--target", "preview"], {
    SITE_ORIGIN: "https://custom-preview.workers.dev",
  });
  assert.equal(envOriginArgs.origin, "https://custom-preview.workers.dev");

  const overrideOriginArgs = parseReleaseArgs(
    ["--target=preview", "--origin=https://override.workers.dev", "--previous-version", "prev_1.2"],
    { SITE_ORIGIN: "https://env.workers.dev" }
  );
  assert.equal(overrideOriginArgs.origin, "https://override.workers.dev");
  assert.equal(overrideOriginArgs.previousVersion, "prev_1.2");

  const rollbackArgs = parseReleaseArgs(["--target", "prod", "--rollback", "--version-id", "ver-123", "--execute"], {});
  assert.equal(rollbackArgs.mode, "rollback");
  assert.equal(rollbackArgs.target, "prod");
  assert.equal(rollbackArgs.versionId, "ver-123");
  assert.equal(rollbackArgs.dryRun, false);

  for (const badArgv of [
    ["--dry-run", "--execute"],
    ["--no-verify", "--execute"],
    ["--skip-verify"],
    ["--unknown-flag"],
    ["positional"],
    ["--target", "staging"],
    ["--target"],
    ["--origin", "--dry-run"],
    ["--version-id", "bad;rm"],
    ["--previous-version", "../oops"],
  ]) {
    assert.throws(
      () => parseReleaseArgs(badArgv, {}),
      RangeError,
      `Expected parseReleaseArgs to reject ${JSON.stringify(badArgv)}`
    );
  }

  const dryNoVerify = parseReleaseArgs(["--target", "preview", "--dry-run", "--no-verify"], {});
  assert.equal(dryNoVerify.dryRun, true);
  assert.equal(dryNoVerify.skipVerify, true);

  assert.equal(
    buildRollbackCommand("wrangler.jsonc", "ver-123"),
    "npx wrangler rollback ver-123 --config wrangler.jsonc"
  );
  assert.equal(
    buildRollbackCommand("wrangler.jsonc"),
    "npx wrangler rollback <PREVIOUS_VERSION_ID> --config wrangler.jsonc"
  );
  assert.throws(() => buildRollbackCommand("wrangler.jsonc", "bad id"), RangeError);

  assert.equal(
    extractLatestVersionId(
      "Created: 2026-12-01\nVersion ID: ver-old-1\nCreated: 2026-12-02\nVersion ID: ver-live-2\n"
    ),
    "ver-live-2"
  );
  assert.equal(
    extractLatestVersionId(
      "Created: 2026-12-02T00:00:00Z\nVersion(s): (100%) 11112222-3333-4444-5555-666677778888\n"
    ),
    "11112222-3333-4444-5555-666677778888"
  );
  assert.equal(extractLatestVersionId(""), null);
});

test("runRelease dry-run makes zero wrangler calls and --execute runs deployments list then deploy or rollback", () => {
  const execCalls = [];
  const logs = [];
  let verifyCalls = 0;

  const dryPreview = runRelease(
    { target: "preview", dryRun: true, origin: PREVIEW_ORIGIN },
    {
      exec: (...args) => execCalls.push(args),
      runVerify: () => {
        verifyCalls += 1;
      },
      log: (line) => logs.push(line),
    }
  );
  assert.equal(dryPreview.ok, true);
  assert.equal(dryPreview.dryRun, true);
  assert.equal(dryPreview.executed, false);
  assert.equal(dryPreview.workerName, "featctl-site-preview");
  assert.equal(verifyCalls, 1);
  assert.equal(execCalls.length, 0);
  assert.ok(logs.some((line) => line.includes("[DRY-RUN]")));

  const tempSiteDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-exec-site-"));
  const repoRoot = path.resolve(SITE_DIR, "..");
  try {
    fs.copyFileSync(path.join(SITE_DIR, "wrangler.jsonc"), path.join(tempSiteDir, "wrangler.jsonc"));
    const execProdCalls = [];
    const prodLogs = [];
    const execProd = runRelease(
      { target: "prod", dryRun: false, origin: `https://${PROD_HOST}` },
      {
        siteDir: tempSiteDir,
        repoRoot,
        exec: (cmd, args, opts) => {
          execProdCalls.push({ cmd, args, cwd: opts.cwd, capture: opts.capture });
          if (args.includes("deployments")) {
            return "Version ID: prev-abc-1\nVersion ID: prev-abc-2\n";
          }
          return "Deployed";
        },
        runVerify: () => {
          verifyCalls += 1;
        },
        log: (line) => prodLogs.push(line),
      }
    );
    assert.equal(execProd.ok, true);
    assert.equal(execProd.dryRun, false);
    assert.equal(execProd.executed, true);
    assert.equal(execProd.previousVersion, "prev-abc-2");
    assert.equal(
      execProd.commands.rollbackCmd,
      "npx wrangler rollback prev-abc-2 --config wrangler.jsonc"
    );
    assert.deepEqual(
      execProdCalls.map((c) => [c.cmd, ...c.args]),
      [
        ["npx", "wrangler", "deployments", "list", "--config", "wrangler.jsonc"],
        ["npx", "wrangler", "deploy", "--config", "wrangler.jsonc"],
      ]
    );
    assert.deepEqual(
      execProdCalls.map((c) => c.capture),
      [true, false],
      "deployments list must capture output while deploy inherits terminal stdio"
    );
    assert.ok(prodLogs.some((line) => line.includes("npx wrangler rollback prev-abc-2 --config wrangler.jsonc")));

    assert.throws(
      () =>
        runRelease(
          { target: "prod", dryRun: false, origin: `https://${PROD_HOST}`, outDir: "other-dist" },
          {
            siteDir: tempSiteDir,
            repoRoot,
            exec: () => {
              throw new Error("must not execute wrangler when outDir mismatches assets.directory");
            },
            runVerify: () => {},
            log: () => {},
          }
        ),
      /requires output directory to match wrangler assets\.directory/
    );

    assert.throws(
      () =>
        runRelease(
          { target: "prod", dryRun: false, skipVerify: true, origin: `https://${PROD_HOST}` },
          {
            siteDir: tempSiteDir,
            repoRoot,
            exec: () => {
              throw new Error("must not execute wrangler when skipVerify is set");
            },
            runVerify: () => {},
            log: () => {},
          }
        ),
      /Cannot combine --no-verify with --execute/
    );

    const authAbortCalls = [];
    assert.throws(
      () =>
        runRelease(
          { target: "prod", dryRun: false, origin: `https://${PROD_HOST}` },
          {
            siteDir: tempSiteDir,
            repoRoot,
            exec: (cmd, args) => {
              authAbortCalls.push([cmd, ...args]);
              throw new Error("Authentication error: invalid API token (401)");
            },
            runVerify: () => {},
            log: () => {},
          }
        ),
      /Failed to record current Cloudflare deployments before deploy/
    );
    assert.equal(authAbortCalls.length, 1, "auth failure on deployments list must abort before deploy");

    const firstLaunchCalls = [];
    const firstLaunch = runRelease(
      { target: "prod", dryRun: false, origin: `https://${PROD_HOST}` },
      {
        siteDir: tempSiteDir,
        repoRoot,
        exec: (cmd, args) => {
          firstLaunchCalls.push([cmd, ...args]);
          if (args.includes("deployments")) {
            throw new Error("API error [code: 10007]: workers.api.error.script_not_found");
          }
          return "Deployed";
        },
        runVerify: () => {},
        log: () => {},
      }
    );
    assert.equal(firstLaunch.ok, true);
    assert.equal(firstLaunch.previousVersion, null);
    assert.equal(
      firstLaunch.commands.rollbackCmd,
      "npx wrangler rollback <PREVIOUS_VERSION_ID> --config wrangler.jsonc"
    );
    assert.equal(firstLaunchCalls.length, 2);
    assert.equal(isWorkerNotFoundError(new Error("code 10007")), true);
    assert.equal(isWorkerNotFoundError(new Error("Worker featctl-site does not exist")), true);
    assert.equal(isWorkerNotFoundError(new Error("Script does not exist")), true);
    assert.equal(isWorkerNotFoundError(new Error("Zone xiaoxiaodong.ai does not exist")), false);
    assert.equal(isWorkerNotFoundError(new Error("Account does not exist")), false);
    assert.equal(isWorkerNotFoundError(new Error("ECONNRESET network timeout")), false);
  } finally {
    fs.rmSync(tempSiteDir, { recursive: true, force: true });
  }

  const rollbackCalls = [];
  const rollbackExec = runRelease(
    { target: "prod", mode: "rollback", dryRun: false, versionId: "ver-999" },
    {
      exec: (cmd, args, opts) => rollbackCalls.push({ argv: [cmd, ...args], capture: opts.capture }),
      log: () => {},
    }
  );
  assert.equal(rollbackExec.ok, true);
  assert.equal(rollbackExec.executed, true);
  assert.deepEqual(rollbackCalls, [
    { argv: ["npx", "wrangler", "rollback", "ver-999", "--config", "wrangler.jsonc"], capture: false },
  ]);

  const rollbackLatestCalls = [];
  const rollbackLatest = runRelease(
    { target: "preview", mode: "rollback", dryRun: false },
    {
      exec: (cmd, args, opts) => rollbackLatestCalls.push({ argv: [cmd, ...args], capture: opts.capture }),
      log: () => {},
    }
  );
  assert.equal(rollbackLatest.ok, true);
  assert.deepEqual(rollbackLatestCalls, [
    { argv: ["npx", "wrangler", "rollback", "--config", "wrangler.preview.jsonc"], capture: false },
  ]);
});

test("defaultExec ignores stdin when capturing queries and inherits stdout/stderr for mutations", () => {
  const captured = defaultExec(
    process.execPath,
    [
      "-e",
      "const fs = require('node:fs'); const stdinText = fs.readFileSync(0, 'utf8'); console.log('CAPTURED:' + stdinText.length);",
    ],
    { cwd: SITE_DIR, capture: true }
  );
  assert.equal(captured.trim(), "CAPTURED:0");

  const releaseUrl = pathToFileURL(RELEASE_SCRIPT).href;
  const inheritRun = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { defaultExec } from ${JSON.stringify(releaseUrl)};
       const ret = defaultExec(process.execPath, ["-e", "console.log('DEPLOY_URL_VISIBLE'); console.error('ROLLBACK_PROMPT_VISIBLE');"], { cwd: process.cwd(), capture: false });
       if (ret !== "") process.exit(2);`,
    ],
    { cwd: SITE_DIR, encoding: "utf8" }
  );
  assert.equal(inheritRun.status, 0, inheritRun.stderr);
  assert.match(inheritRun.stdout, /DEPLOY_URL_VISIBLE/);
  assert.match(inheritRun.stderr, /ROLLBACK_PROMPT_VISIBLE/);
});

test("runSiteVerify strips SITE_ORIGIN, SITE_ENV, and PREVIEW so dry-runs without --no-verify keep dist clean", () => {
  const sourceEnv = {
    PATH: process.env.PATH,
    SITE_ORIGIN: "https://custom-preview.workers.dev",
    SITE_ENV: "preview",
    PREVIEW: "1",
    KEEP_ME: "yes",
  };
  const cleaned = buildVerifyEnv(sourceEnv);
  assert.equal(cleaned.SITE_ORIGIN, undefined);
  assert.equal(cleaned.SITE_ENV, undefined);
  assert.equal(cleaned.PREVIEW, undefined);
  assert.equal(cleaned.KEEP_ME, "yes");
  assert.equal(sourceEnv.SITE_ORIGIN, "https://custom-preview.workers.dev");

  const tempSiteDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-env-verify-"));
  const repoRoot = path.resolve(SITE_DIR, "..");
  const buildUrl = pathToFileURL(path.join(SITE_DIR, "scripts", "build.mjs")).href;
  const checkUrl = pathToFileURL(path.join(SITE_DIR, "scripts", "check.mjs")).href;
  const releaseUrl = pathToFileURL(RELEASE_SCRIPT).href;
  const seoTestPath = path.join(SITE_DIR, "test", "locales-seo.test.mjs");

  try {
    fs.copyFileSync(
      path.join(SITE_DIR, "wrangler.preview.jsonc"),
      path.join(tempSiteDir, "wrangler.preview.jsonc")
    );
    fs.copyFileSync(path.join(SITE_DIR, "wrangler.jsonc"), path.join(tempSiteDir, "wrangler.jsonc"));
    fs.writeFileSync(
      path.join(tempSiteDir, "verify-runner.mjs"),
      `import { execFileSync } from "node:child_process";
import path from "node:path";
import { buildSite } from ${JSON.stringify(buildUrl)};
import { runChecks } from ${JSON.stringify(checkUrl)};

if (process.env.SITE_ORIGIN || process.env.SITE_ENV || process.env.PREVIEW) {
  console.error("Leaked release env into verify:", process.env.SITE_ORIGIN, process.env.SITE_ENV, process.env.PREVIEW);
  process.exit(1);
}
const outDir = path.join(process.cwd(), "dist");
buildSite({ outDir });
runChecks({ distDir: outDir, repoRoot: ${JSON.stringify(repoRoot)} });
execFileSync(process.execPath, ["--test", ${JSON.stringify(seoTestPath)}], {
  cwd: ${JSON.stringify(SITE_DIR)},
  stdio: "inherit",
});
`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(tempSiteDir, "package.json"),
      JSON.stringify({
        name: "featctl-verify-fixture",
        private: true,
        type: "module",
        scripts: { verify: "node verify-runner.mjs" },
      }),
      "utf8"
    );

    const cases = [
      {
        label: "preview dry-run with SITE_ORIGIN",
        argv: ["--target", "preview", "--dry-run"],
        extraEnv: { SITE_ORIGIN: "https://custom-preview.workers.dev" },
        expectedOrigin: "https://custom-preview.workers.dev",
      },
      {
        label: "preview dry-run with SITE_ORIGIN + SITE_ENV=preview + PREVIEW=1",
        argv: ["--target", "preview", "--dry-run"],
        extraEnv: {
          SITE_ORIGIN: "https://custom-preview.workers.dev",
          SITE_ENV: "preview",
          PREVIEW: "1",
        },
        expectedOrigin: "https://custom-preview.workers.dev",
      },
      {
        label: "prod dry-run with SITE_ENV=preview + PREVIEW=1",
        argv: ["--target", "prod", "--dry-run"],
        extraEnv: { SITE_ENV: "preview", PREVIEW: "1" },
        expectedOrigin: `https://${PROD_HOST}`,
      },
      {
        label: "prod dry-run with explicit --origin overriding polluted SITE_ORIGIN",
        argv: ["--target", "prod", "--origin", `https://${PROD_HOST}`, "--dry-run"],
        extraEnv: {
          SITE_ORIGIN: "https://custom-preview.workers.dev",
          SITE_ENV: "preview",
          PREVIEW: "1",
        },
        expectedOrigin: `https://${PROD_HOST}`,
      },
    ];

    for (const tc of cases) {
      const childEnv = { ...process.env };
      delete childEnv.SITE_ORIGIN;
      delete childEnv.SITE_ENV;
      delete childEnv.PREVIEW;
      Object.assign(childEnv, tc.extraEnv);

      const res = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { parseReleaseArgs, runRelease } from ${JSON.stringify(releaseUrl)};
           const parsed = parseReleaseArgs(${JSON.stringify(tc.argv)}, process.env);
           if (parsed.skipVerify) process.exit(3);
           runRelease(parsed, { siteDir: ${JSON.stringify(tempSiteDir)}, repoRoot: ${JSON.stringify(repoRoot)} });`,
        ],
        { cwd: tempSiteDir, encoding: "utf8", env: childEnv }
      );
      assert.equal(res.status, 0, `${tc.label} failed:\n${res.stderr}\n${res.stdout}`);
      assert.match(res.stdout, /\[DRY-RUN\]/);
      assert.ok(
        res.stdout.includes(`origin: ${tc.expectedOrigin}`),
        `${tc.label}: expected origin ${tc.expectedOrigin} in stdout:\n${res.stdout}`
      );

      const robots = fs.readFileSync(path.join(tempSiteDir, "dist", "robots.txt"), "utf8");
      const headers = fs.readFileSync(path.join(tempSiteDir, "dist", "_headers"), "utf8");
      const indexHtml = fs.readFileSync(path.join(tempSiteDir, "dist", "index.html"), "utf8");
      assert.equal(/Disallow:\s*\//i.test(robots), false, `${tc.label}: dist/robots.txt polluted with Disallow`);
      assert.equal(/noindex/i.test(headers), false, `${tc.label}: dist/_headers polluted with noindex`);
      assert.equal(/noindex/i.test(indexHtml), false, `${tc.label}: dist/index.html polluted with noindex`);
      assert.equal(
        robots.includes("custom-preview.workers.dev") || indexHtml.includes("custom-preview.workers.dev"),
        false,
        `${tc.label}: dist polluted with custom-preview.workers.dev`
      );
    }
  } finally {
    fs.rmSync(tempSiteDir, { recursive: true, force: true });
  }
});

test("runSiteVerify executes real npm run verify and surfaces failure details", () => {
  const okDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-verify-ok-"));
  const failDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-verify-fail-"));
  try {
    fs.writeFileSync(
      path.join(okDir, "package.json"),
      JSON.stringify({ name: "verify-ok", private: true, scripts: { verify: "node -e \"process.exit(0)\"" } }),
      "utf8"
    );
    assert.deepEqual(runSiteVerify({ siteDir: okDir }), { ran: true });

    fs.writeFileSync(
      path.join(failDir, "package.json"),
      JSON.stringify({
        name: "verify-fail",
        private: true,
        scripts: { verify: "node -e \"console.error('broken check'); process.exit(1)\"" },
      }),
      "utf8"
    );
    assert.throws(() => runSiteVerify({ siteDir: failDir }), /broken check/);
  } finally {
    fs.rmSync(okDir, { recursive: true, force: true });
    fs.rmSync(failDir, { recursive: true, force: true });
  }
});

test("CLI dry-run E2E spawns preview, prod, rollback, and invalid origin rejection without dirtying site/dist", () => {
  const distDir = path.join(SITE_DIR, "dist");
  const hadDistBefore = fs.existsSync(distDir);
  const robotsBefore =
    hadDistBefore && fs.existsSync(path.join(distDir, "robots.txt"))
      ? fs.readFileSync(path.join(distDir, "robots.txt"), "utf8")
      : null;
  const headersBefore =
    hadDistBefore && fs.existsSync(path.join(distDir, "_headers"))
      ? fs.readFileSync(path.join(distDir, "_headers"), "utf8")
      : null;

  const previewRun = spawnSync(
    process.execPath,
    [RELEASE_SCRIPT, "--target", "preview", "--dry-run", "--no-verify"],
    { cwd: SITE_DIR, encoding: "utf8" }
  );
  assert.equal(previewRun.status, 0, previewRun.stderr);
  assert.match(previewRun.stdout, /\[DRY-RUN\]/);
  assert.match(previewRun.stdout, /featctl-site-preview/);
  assert.match(previewRun.stdout, /wrangler\.preview\.jsonc/);
  assert.match(previewRun.stdout, /wrangler rollback/);

  if (!hadDistBefore) {
    assert.equal(fs.existsSync(distDir), false, "preview dry-run must not create site/dist");
  } else {
    const robotsAfter = fs.readFileSync(path.join(distDir, "robots.txt"), "utf8");
    const headersAfter = fs.readFileSync(path.join(distDir, "_headers"), "utf8");
    assert.equal(robotsAfter, robotsBefore, "preview dry-run must leave site/dist/robots.txt untouched");
    assert.equal(headersAfter, headersBefore, "preview dry-run must leave site/dist/_headers untouched");
    assert.equal(/Disallow:\s*\//i.test(robotsAfter), false, "site/dist must not contain preview robots.txt");
    assert.equal(/noindex/i.test(headersAfter), false, "site/dist must not contain preview _headers");
  }

  const prodTempOut = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-cli-prod-"));
  try {
    const prodRun = spawnSync(
      process.execPath,
      [RELEASE_SCRIPT, "--target", "prod", "--dry-run", "--no-verify", "--out-dir", prodTempOut],
      { cwd: SITE_DIR, encoding: "utf8" }
    );
    assert.equal(prodRun.status, 0, prodRun.stderr);
    assert.match(prodRun.stdout, /\[DRY-RUN\]/);
    assert.match(prodRun.stdout, /featctl-site/);
    assert.match(prodRun.stdout, /wrangler\.jsonc/);
    assert.match(prodRun.stdout, /wrangler rollback/);
    assert.equal(
      fs.readFileSync(path.join(prodTempOut, "robots.txt"), "utf8"),
      `User-agent: *\nAllow: /\n\nSitemap: https://${PROD_HOST}/sitemap.xml\n`
    );
  } finally {
    fs.rmSync(prodTempOut, { recursive: true, force: true });
  }

  const badOriginRun = spawnSync(
    process.execPath,
    [RELEASE_SCRIPT, "--target", "prod", "--origin", "https://wrong.example", "--dry-run", "--no-verify"],
    { cwd: SITE_DIR, encoding: "utf8" }
  );
  assert.notEqual(badOriginRun.status, 0);
  assert.match(badOriginRun.stderr, /must strictly equal feat\.xiaoxiaodong\.ai/);

  const badNoVerifyExecRun = spawnSync(
    process.execPath,
    [RELEASE_SCRIPT, "--target", "prod", "--execute", "--no-verify"],
    { cwd: SITE_DIR, encoding: "utf8" }
  );
  assert.notEqual(badNoVerifyExecRun.status, 0);
  assert.match(badNoVerifyExecRun.stderr, /Cannot combine --no-verify with --execute/);

  const rollbackRun = spawnSync(
    process.execPath,
    [RELEASE_SCRIPT, "--target", "prod", "--rollback", "--version-id", "ver-123", "--dry-run"],
    { cwd: SITE_DIR, encoding: "utf8" }
  );
  assert.equal(rollbackRun.status, 0, rollbackRun.stderr);
  assert.match(rollbackRun.stdout, /\[DRY-RUN\]/);
  assert.match(rollbackRun.stdout, /npx wrangler rollback ver-123 --config wrangler\.jsonc/);

  const helpRun = spawnSync(process.execPath, [RELEASE_SCRIPT, "--help"], {
    cwd: SITE_DIR,
    encoding: "utf8",
  });
  assert.equal(helpRun.status, 0, helpRun.stderr);
  assert.match(helpRun.stdout, /Usage: node scripts\/release\.mjs/);
});
