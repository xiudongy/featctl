"""Focused tests for Builder/Checker separation: clean review pack, isolated runner, and minimal gates."""

from __future__ import annotations

import contextlib
import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from featctl.cli import main
from featctl.config import load_settings
from featctl.forge import GitHubAdapter, normalize_remote_ref


class TestIndependentChecker(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.git("init", "-b", "main")
        self.git("config", "user.name", "Alice")
        self.git("config", "user.email", "alice@example.com")
        self.cli("init", "--forge", "local")
        self.cfg = self.root / ".featctl.toml"
        self.commit("init featctl")
        self.git("checkout", "-b", "feat/checker-demo")
        self.cli("new", "CHK-1", "--tier", "2", "--title", "Starred Pagination")
        self.fdir = self.root / ".featctl/CHK-1"
        self.plan = self.fdir / "outcome.md"
        self.plan.write_text(
            "# CHK-1: Starred Pagination\n\n"
            "## Outcome\n"
            "1. Users can paginate starred documents reliably.\n\n"
            "## Invariants\n"
            "1. [INV-01] Unstarring an item on page 1 never skips an item on page 2.\n\n"
            "## Non-Goals\n"
            "1. No team-wide shared folders.\n\n"
            "## Verification\n"
            "- [INV-01] Unstar item 1 of 26 and load page 2; observe all 25 remaining items.\n\n"
            "## Risk & Rollout\n"
            "- Declared Risk Tier: Tier 2\n",
            encoding="utf-8",
        )
        self.cli("preview", "CHK-1", "--stage", "design", "--approve", "--approver", "human:devin")
        (self.root / "src").mkdir()
        (self.root / "src/stars.py").write_text("def page(offset):\n    return offset\n", encoding="utf-8")
        (self.root / "tests").mkdir()
        (self.root / "tests/test_stars.py").write_text("def test_inv01():\n    # INV-01\n    assert True\n", encoding="utf-8")
        self.commit("feat: initial stars implementation")

    def git(self, *args: str) -> str:
        return subprocess.run(
            ["git", *args], cwd=self.root, check=True, capture_output=True, text=True
        ).stdout.strip()

    def commit(self, msg: str) -> None:
        self.git("add", ".")
        self.git("commit", "-m", msg)

    def cli(self, *args: str, error: str = "") -> dict:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.chdir(self.root), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = main(list(args))
        self.assertEqual(code, 1 if error else 0, err.getvalue())
        if error:
            self.assertIn(error, err.getvalue())
            return {}
        return json.loads(out.getvalue())

    def test_pack_excludes_builder_rationale_and_requires_clean_worktree(self) -> None:
        self.cli("bundle", "CHK-1", "--summary", "BUILDER_SECRET_RATIONALE_DO_NOT_LEAK")

        scratch = self.root / "src/dirty.py"
        scratch.write_text("x = 1\n", encoding="utf-8")
        self.cli("check", "CHK-1", "--pack", error="Working tree is dirty")
        scratch.unlink()

        pack1 = self.cli("check", "CHK-1", "--pack")
        pack2 = self.cli("check", "CHK-1", "--pack")
        self.assertEqual(pack1["pack_sha256"], pack2["pack_sha256"])

        pack_text = (self.fdir / "checker-pack.json").read_text(encoding="utf-8")
        prompt_text = (self.fdir / "checker-prompt.md").read_text(encoding="utf-8")
        diff_text = (self.fdir / "checker-diff.patch").read_text(encoding="utf-8")

        self.assertNotIn("BUILDER_SECRET_RATIONALE_DO_NOT_LEAK", pack_text)
        self.assertNotIn("BUILDER_SECRET_RATIONALE_DO_NOT_LEAK", prompt_text)
        self.assertIn("src/stars.py", diff_text)
        self.assertIn("INV-01", prompt_text)
        pack_obj = json.loads(pack_text)
        self.assertEqual(pack_obj["test_files"], ["tests/test_stars.py"])
        self.assertIn("builder_rationale", pack_obj["excludes"])

    def test_isolated_command_uses_detached_worktree_enforces_readonly_and_cleans_up(self) -> None:
        checker_script = (
            'python3 -c \''
            'import json, os, pathlib, subprocess; '
            'assert os.environ["FEATCTL_ROLE"] == "checker"; '
            'assert pathlib.Path(os.environ["FEATCTL_PACK_PATH"]).is_file(); '
            'assert pathlib.Path(os.environ["FEATCTL_DIFF_PATH"]).is_file(); '
            'assert pathlib.Path(os.environ["FEATCTL_PROMPT_PATH"]).is_file(); '
            'wt = pathlib.Path(os.environ["FEATCTL_WORKTREE_PATH"]); '
            'assert pathlib.Path.cwd().resolve() == wt.resolve(); '
            'head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip(); '
            'assert head == os.environ["FEATCTL_COMMIT_SHA"]; '
            'payload = {'
            '"verdict": "approve", '
            '"actor": "checker:isolated-bot", '
            '"summary": "Detached worktree audit passed.", '
            '"checks_run": [{"inv": "INV-01", "case": "detached_probe", "status": "pass", "observed": "verified"}], '
            '"findings": []'
            '}; '
            'pathlib.Path(os.environ["FEATCTL_RESULT_PATH"]).write_text(json.dumps(payload))'
            '\''
        )
        before_worktrees = self.git("worktree", "list")
        res = self.cli("check", "CHK-1", "--command", checker_script)
        self.assertEqual(res["mode"], "isolated_command")
        self.assertEqual(res["review"]["verdict"], "approve")
        self.assertEqual(res["review"]["actor"], "checker:isolated-bot")
        self.assertEqual(self.git("worktree", "list"), before_worktrees)

        # Multi-line pretty-printed JSON on stdout after log lines parses cleanly
        multiline_cmd = (
            'python3 -c \''
            'import json; print("running probe..."); '
            'print(json.dumps({"verdict": "approve", "actor": "checker:pretty", '
            '"summary": "ok", "checks_run": [{"case": "ml", "status": "pass"}]}, indent=2))'
            '\''
        )
        ml_res = self.cli("check", "CHK-1", "--command", multiline_cmd)
        self.assertEqual(ml_res["review"]["actor"], "checker:pretty")
        self.assertEqual(self.git("worktree", "list"), before_worktrees)

        # Tracked edits inside detached worktree are rejected and cleaned up
        tamper_cmd = (
            'echo "# mutated" >> src/stars.py && '
            'echo \'{"verdict":"approve","actor":"checker:bad"}\''
        )
        self.cli("check", "CHK-1", "--command", tamper_cmd, error="must remain read-only")
        self.assertEqual(self.git("worktree", "list"), before_worktrees)
        self.assertNotIn("# mutated", (self.root / "src/stars.py").read_text(encoding="utf-8"))

        # Non-zero exit code with verdict=approve is rejected
        bad_exit_cmd = 'echo \'{"verdict":"approve","actor":"checker:bad"}\' && exit 2'
        self.cli("check", "CHK-1", "--command", bad_exit_cmd, error="exited non-zero")
        self.assertEqual(self.git("worktree", "list"), before_worktrees)

    def test_multi_round_lifecycle_stale_detection_and_decision_view(self) -> None:
        # Unreviewed commit is allowed to open Draft PR by default, honestly marked unreviewed
        b0 = self.cli("bundle", "CHK-1")
        self.assertTrue(b0["ready_to_ship"], b0["blockers"])
        self.assertEqual(b0["checker_verdict"], "missing")
        body0 = self.cli("ship", "CHK-1", "--dry-run")["body"]
        self.assertIn("### Independent Checker Review", body0)
        self.assertIn("`unreviewed`", body0)

        # Round 1: Checker finds a P1 bug -> active request_changes blocks ship
        pack1 = self.cli("check", "CHK-1", "--pack")
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "request_changes",
            "--actor",
            "checker:subagent-1",
            "--pack-sha",
            pack1["pack_sha256"],
            "--summary",
            "Pagination skips item 25 after unstar.",
            "--check",
            json.dumps({"inv": "INV-01", "case": "unstar_then_load_more", "status": "fail", "observed": "saw 24/25"}),
            "--finding",
            json.dumps(
                {
                    "severity": "P1",
                    "summary": "Offset not decremented on unstar",
                    "location": "src/stars.py:1",
                    "invariant": "INV-01",
                }
            ),
        )
        b1 = self.cli("bundle", "CHK-1")
        self.assertFalse(b1["ready_to_ship"])
        self.assertTrue(any("requested changes" in msg for msg in b1["blockers"]))
        self.cli("ship", "CHK-1", "--dry-run", error="Cannot ship CHK-1")

        # Builder commits fix -> previous review automatically becomes stale
        (self.root / "src/stars.py").write_text("def page(offset, removed=0):\n    return max(0, offset - removed)\n", encoding="utf-8")
        self.commit("fix: decrement offset on unstar")

        b_stale = self.cli("bundle", "CHK-1")
        self.assertEqual(b_stale["checker_verdict"], "stale")
        # Stale pack-sha rejected when recording verdict
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:subagent-2",
            "--pack-sha",
            pack1["pack_sha256"],
            error="Stale checker-pack.json",
        )

        # Opt-in enforce = true blocks shipping while review is stale
        self.cfg.write_text(
            self.cfg.read_text(encoding="utf-8").replace("enforce = false", "enforce = true"),
            encoding="utf-8",
        )
        self.commit("chore: opt-in checker enforcement")
        b_enforced = self.cli("bundle", "CHK-1")
        self.assertFalse(b_enforced["ready_to_ship"])
        self.assertTrue(any("stale" in msg for msg in b_enforced["blockers"]))

        # Round 2: Fresh pack + Checker approves with artifact -> ships cleanly with history
        art = self.fdir / "artifacts/probe.txt"
        art.parent.mkdir(parents=True, exist_ok=True)
        art.write_text("25/25 items observed\n", encoding="utf-8")

        pack2 = self.cli("check", "CHK-1", "--pack")
        result_file = self.fdir / "verdict-r2.json"
        result_file.write_text(
            json.dumps(
                {
                    "verdict": "approve",
                    "actor": "checker:subagent-2",
                    "summary": "Re-verified pagination after unstar; all 25 items appear.",
                    "checks_run": [
                        {
                            "inv": "INV-01",
                            "case": "unstar_then_load_more",
                            "status": "pass",
                            "observed": "25/25 remaining items returned",
                            "artifact": "artifacts/probe.txt",
                        }
                    ],
                    "findings": [],
                }
            ),
            encoding="utf-8",
        )
        res2 = self.cli(
            "check",
            "CHK-1",
            "--result-file",
            str(result_file),
            "--pack-sha",
            pack2["pack_sha256"],
        )
        self.assertEqual(len(res2["review"]["history"]), 1)
        self.assertEqual(res2["review"]["history"][0]["verdict"], "request_changes")

        b2 = self.cli("bundle", "CHK-1")
        self.assertTrue(b2["ready_to_ship"], b2["blockers"])
        body2 = self.cli("ship", "CHK-1", "--dry-run")["body"]
        self.assertIn("`approve` by `checker:subagent-2`", body2)
        self.assertIn("Prior Rounds (1)", body2)
        self.assertIn("unstar_then_load_more", body2)
        self.assertIn("artifacts/probe.txt", body2)

        # Changing referenced artifact after bundle invalidates ship
        art.write_text("changed\n", encoding="utf-8")
        self.cli("ship", "CHK-1", "--dry-run", error="Changed artifact: artifacts/probe.txt")

    def test_safety_hygiene_privacy_symlinks_and_payload_types(self) -> None:
        pack_sha = self.cli("check", "CHK-1", "--pack")["pack_sha256"]

        # Same actor as builder rejected
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "builder:Alice",
            error="distinct from Product Builder",
        )

        # Privacy scanner blocks secrets in review text
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:codex",
            "--summary",
            "Leaked ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456",
            error="Privacy scanner blocked",
        )

        # Path traversal in check artifact rejected
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:codex",
            "--check",
            json.dumps({"case": "c1", "status": "pass", "artifact": "artifacts/../outcome.md"}),
            error="unsafe local artifact",
        )

        # Relative symlink to --result-file rejected
        real_res = self.fdir / "real-verdict.json"
        real_res.write_text(json.dumps({"verdict": "approve", "actor": "checker:sym"}), encoding="utf-8")
        sym_res = self.fdir / "sym-verdict.json"
        sym_res.symlink_to(real_res)
        self.cli(
            "check",
            "CHK-1",
            "--result-file",
            ".featctl/CHK-1/sym-verdict.json",
            "--pack-sha",
            pack_sha,
            error="Refusing to read symlinked state file",
        )

        # Malformed payload types rejected cleanly instead of coerced
        bad_payload = self.fdir / "bad.json"
        bad_payload.write_text(
            json.dumps({"verdict": "approve", "actor": None, "findings": {"severity": "P1", "summary": "x"}}),
            encoding="utf-8",
        )
        self.cli(
            "check",
            "CHK-1",
            "--result-file",
            str(bad_payload),
            "--pack-sha",
            pack_sha,
            error="must be a string",
        )

        # Invalid [checker].enforce type rejected cleanly
        self.cfg.write_text(
            self.cfg.read_text(encoding="utf-8").replace("enforce = false", 'enforce = "yes"'),
            encoding="utf-8",
        )
        with self.assertRaisesRegex(Exception, "must be a boolean"):
            load_settings(self.root)

    def test_remote_ref_normalization_handles_origin_prefix(self) -> None:
        self.assertEqual(normalize_remote_ref("refs/remotes/origin/main"), "main")
        self.assertEqual(normalize_remote_ref("origin/feat/v0.5"), "feat/v0.5")
        self.cfg.write_text(
            self.cfg.read_text(encoding="utf-8").replace('provider = "local"', 'provider = "github"'),
            encoding="utf-8",
        )
        self.commit("chore: github forge")
        with tempfile.TemporaryDirectory() as mirror:
            self.git("clone", "--bare", ".", mirror)
            self.git("remote", "add", "origin", mirror)
            self.git("fetch", "origin")
            self.assertEqual(len(GitHubAdapter(self.root).remote_base_sha("origin/main")), 40)
            self.cli("bundle", "CHK-1", "--base", "origin/main")
            with patch("featctl.forge.GitHubAdapter.upsert_draft_pull_request", return_value={"action": "created"}) as pub:
                self.git("push", "origin", "feat/checker-demo")
                self.cli("ship", "CHK-1", "--base", "origin/main")
                pub.assert_called_once()


if __name__ == "__main__":
    unittest.main()
