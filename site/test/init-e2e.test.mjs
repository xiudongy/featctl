import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { DEFAULT_FORGE, RUNTIMES } from "../src/facts.js";
import { SITE_DIR } from "../scripts/build.mjs";

const REPO_ROOT = path.resolve(SITE_DIR, "..");

const EXPECTED_SKILL_FILES = [
  "SKILL.md",
  "roles/designer.md",
  "roles/builder.md",
  "roles/checker.md",
  "references/verification.md",
];

function runFeatctlInit(repoDir, runtimeId) {
  const stdout = execFileSync(
    "python3",
    ["-m", "featctl", "init", "--runtime", runtimeId, "--forge", DEFAULT_FORGE],
    {
      cwd: repoDir,
      encoding: "utf8",
      env: {
        ...process.env,
        PYTHONPATH: REPO_ROOT,
      },
    }
  );
  return JSON.parse(stdout);
}

test("featctl init installs Skill Pack to facts.js paths and preserves existing .featctl.toml", () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-init-e2e-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: tmpRepo });

    for (const [index, rt] of RUNTIMES.entries()) {
      const result = runFeatctlInit(tmpRepo, rt.id);
      assert.equal(result.command, "init");
      assert.equal(result.forge, DEFAULT_FORGE);
      assert.equal(result.config_written, index === 0);
      assert.equal(result.skill_installed, rt.skillDir);

      for (const rel of EXPECTED_SKILL_FILES) {
        const installedPath = path.join(tmpRepo, rt.skillDir, rel);
        assert.ok(
          fs.existsSync(installedPath),
          `Expected installed skill file for ${rt.id}: ${installedPath}`
        );
      }
    }

    const cfgPath = path.join(tmpRepo, ".featctl.toml");
    assert.match(fs.readFileSync(cfgPath, "utf8"), /provider = "local"/);
    assert.match(fs.readFileSync(path.join(tmpRepo, ".gitignore"), "utf8"), /^\.featctl\/$/m);
    const sentinel = 'version = 2\n[forge]\nprovider = "local"\nauto_merge = "off"\n# custom sentinel\n';
    fs.writeFileSync(cfgPath, sentinel, "utf8");

    const rerun = runFeatctlInit(tmpRepo, "codex");
    assert.equal(rerun.config_written, false);
    assert.equal(fs.readFileSync(cfgPath, "utf8"), sentinel);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});
