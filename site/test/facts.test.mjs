import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  BUDGET_GZIP_BYTES,
  COMMANDS,
  DEFAULT_FORGE,
  DEFAULT_RUNTIME,
  DOCS_URLS,
  FORGES,
  INSTALL_COMMAND,
  REPO_URL,
  REQUIREMENTS,
  RUNTIME_BY_ID,
  RUNTIMES,
  VERSION,
  getRuntime,
  initCommand,
} from "../src/facts.js";
import { LANG_BY_CODE, LANGS, getLang, home } from "../src/langs.js";
import { SITE_DIR, validateContentParity } from "../scripts/build.mjs";

const REPO_ROOT = path.resolve(SITE_DIR, "..");

test("facts registries are frozen and well-formed", () => {
  assert.equal(VERSION, "0.8.0");
  assert.equal(REPO_URL, "https://github.com/xiudongy/featctl");
  assert.equal(DOCS_URLS.zh, "https://github.com/xiudongy/featctl/blob/main/README.zh-CN.md");
  assert.equal(DOCS_URLS.en, "https://github.com/xiudongy/featctl/blob/main/README.md");
  assert.equal(INSTALL_COMMAND, "uv tool install git+https://github.com/xiudongy/featctl.git");
  assert.equal(DEFAULT_RUNTIME, "codex");
  assert.equal(DEFAULT_FORGE, "local");
  assert.deepEqual([...FORGES], ["github", "gitlab", "local"]);
  assert.deepEqual([...COMMANDS], ["init", "new", "preview", "check", "bundle", "ship", "learn"]);
  assert.equal(BUDGET_GZIP_BYTES, 81920);
  assert.equal(REQUIREMENTS.python, "3.12+");
  assert.deepEqual([...REQUIREMENTS.os], ["macOS", "Linux"]);
  assert.equal(REQUIREMENTS.license, "MIT");
  assert.equal(REQUIREMENTS.runtimeDeps, 0);
  assert.equal(REQUIREMENTS.autoMerge, "off");
  assert.equal(REQUIREMENTS.checkerDefaultEnforce, false);

  assert.ok(Object.isFrozen(DOCS_URLS));
  assert.ok(Object.isFrozen(FORGES));
  assert.ok(Object.isFrozen(COMMANDS));
  assert.ok(Object.isFrozen(RUNTIMES));
  assert.ok(Object.isFrozen(RUNTIME_BY_ID));
  assert.ok(Object.isFrozen(REQUIREMENTS));
  assert.ok(Object.isFrozen(REQUIREMENTS.os));
  for (const rt of RUNTIMES) {
    assert.ok(Object.isFrozen(rt));
  }
});

test("getRuntime and initCommand validate inputs strictly", () => {
  assert.equal(getRuntime("codex").skillDir, ".codex/prompts/featctl");
  assert.equal(getRuntime("claude").skillDir, ".claude/commands/featctl");
  assert.equal(getRuntime("antigravity").skillDir, ".agents/workflows/featctl");

  assert.equal(initCommand("codex"), "featctl init --runtime codex --forge local");
  assert.equal(initCommand("claude", "github"), "featctl init --runtime claude --forge github");
  assert.equal(initCommand("antigravity", "gitlab"), "featctl init --runtime antigravity --forge gitlab");

  for (const badRuntime of ["", "cursor", "__proto__", "toString", null, 42]) {
    assert.throws(() => getRuntime(badRuntime), RangeError);
    assert.throws(() => initCommand(badRuntime), RangeError);
  }
  for (const badForge of ["", "bitbucket", "__proto__", null, 1]) {
    assert.throws(() => initCommand("codex", badForge), RangeError);
  }
});

test("langs registry resolves routes and rejects unknown codes", () => {
  assert.equal(LANGS.length, 10);
  assert.ok(Object.isFrozen(LANGS));
  assert.ok(Object.isFrozen(LANG_BY_CODE));

  assert.equal(getLang("zh").html, "zh-CN");
  assert.equal(getLang("en").html, "en");
  assert.equal(home("zh"), "/");
  assert.equal(home("en"), "/en/");

  for (const badLang of ["", "it", "xx", "zh-CN", "__proto__", null]) {
    assert.throws(() => getLang(badLang), RangeError);
    assert.throws(() => home(badLang), RangeError);
  }
});

test("all 10 locale content files have identical recursive keys and clean v0.8.0 copy", () => {
  const enCopy = JSON.parse(fs.readFileSync(path.join(SITE_DIR, "content", "en.json"), "utf8"));
  for (const lang of LANGS) {
    const copy = JSON.parse(
      fs.readFileSync(path.join(SITE_DIR, "content", `${lang.code}.json`), "utf8")
    );
    validateContentParity(enCopy, copy, "", lang.code);

    const raw = JSON.stringify(copy);
    assert.equal(/\bv?0\.6\.0\b/.test(raw), false, `${lang.code}.json must not contain v0.6.0`);
    assert.ok(raw.includes(`v${VERSION}`), `${lang.code}.json must mention v${VERSION}`);
    assert.equal(raw.includes("\u2014"), false, `${lang.code}.json must not contain em dash`);
  }
});

test("facts.js matches repository source-of-truth files", () => {
  const pyproject = fs.readFileSync(path.join(REPO_ROOT, "pyproject.toml"), "utf8");
  const initPy = fs.readFileSync(path.join(REPO_ROOT, "featctl", "__init__.py"), "utf8");
  const cliPy = fs.readFileSync(path.join(REPO_ROOT, "featctl", "cli.py"), "utf8");
  const configPy = fs.readFileSync(path.join(REPO_ROOT, "featctl", "config.py"), "utf8");

  assert.equal(pyproject.match(/^version\s*=\s*"([^"]+)"/m)?.[1], VERSION);
  assert.equal(initPy.match(/^__version__\s*=\s*"([^"]+)"/m)?.[1], VERSION);
  assert.equal(pyproject.match(/^Repository\s*=\s*"([^"]+)"/m)?.[1], REPO_URL);
  assert.match(pyproject, /^dependencies\s*=\s*\[\s*\]/m);
  assert.match(pyproject, /^requires-python\s*=\s*">=3\.12"/m);

  const runtimeBlock = cliPy.match(/RUNTIME_SKILL_DIRS[^=]*=\s*\{([\s\S]*?)\}/)?.[1] || "";
  const cliSkillDirs = Object.fromEntries(
    [...runtimeBlock.matchAll(/["']([^"']+)["']\s*:\s*Path\(\s*["']([^"']+)["']\s*\)/g)].map((m) => [
      m[1],
      m[2],
    ])
  );
  assert.deepEqual(
    cliSkillDirs,
    Object.fromEntries(RUNTIMES.map((rt) => [rt.id, rt.skillDir]))
  );

  const cliCommands = [...cliPy.matchAll(/\bsub\.add_parser\(\s*["']([^"']+)["']/g)].map((m) => m[1]);
  assert.deepEqual(cliCommands, [...COMMANDS]);

  const forgeChoices = [
    ...(cliPy.match(/p_init\.add_argument\(\s*["']--forge["'][^)]*choices=\[([^\]]+)\]/)?.[1] || "").matchAll(
      /["']([^"']+)["']/g
    ),
  ].map((m) => m[1]);
  assert.deepEqual(forgeChoices, [...FORGES]);

  assert.match(configPy, /auto_merge:\s*str\s*=\s*"off"/);
  const checkerBlock = configPy.match(/class CheckerConfig:[\s\S]*?(?=\n@dataclass|\nclass |$)/)?.[0] || "";
  assert.match(checkerBlock, /enforce:\s*bool\s*=\s*False/);

  assert.ok(fs.existsSync(path.join(REPO_ROOT, "README.md")));
  assert.ok(fs.existsSync(path.join(REPO_ROOT, "README.zh-CN.md")));
});
