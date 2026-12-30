"""Tests for featctl v0.3.0 features (worktrees, smoke preview, invariant matrix, env/scoped verify, learn)."""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from featctl.bundle import render_decision_markdown
from featctl.cli import main
from featctl.forge import git_changed_files
from featctl.outcome import parse_outcome


def _git(cwd: Path, *args: str) -> str:
    proc = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=True)
    return proc.stdout.strip()


def _run_cli(cwd: Path, argv: list[str], extra_env: dict[str, str] | None = None) -> tuple[int, str, str]:
    old_cwd = Path.cwd()
    stdout_buf = io.StringIO()
    stderr_buf = io.StringIO()
    env_patch = mock.patch.dict(os.environ, extra_env or {}, clear=False)
    try:
        os.chdir(cwd)
        with env_patch, contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
            code = main(argv)
    finally:
        os.chdir(old_cwd)
    return code, stdout_buf.getvalue(), stderr_buf.getvalue()


class TestV03Features(unittest.TestCase):
    def _init_repo(self, root: Path) -> None:
        _git(root, "init", "-b", "main")
        _git(root, "config", "user.name", "Alice")
        _git(root, "config", "user.email", "alice@example.com")
        (root / "README.md").write_text("# Demo\n", encoding="utf-8")
        _git(root, "add", "README.md")
        _git(root, "commit", "-m", "init")

    def test_untracked_files_detected_and_explain_risk(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._init_repo(root)
            _run_cli(root, ["init", "--forge", "local"])
            _run_cli(root, ["new", "FEAT-UNTRACKED", "--tier", "1", "--title", "Schema Change"])

            # Create an untracked file under a tier2 path and a file inside .featctl/
            (root / "api/schema").mkdir(parents=True)
            (root / "api/schema/v2.json").write_text("{}\n", encoding="utf-8")
            (root / ".featctl/scratch.txt").write_text("ignored\n", encoding="utf-8")

            changed = git_changed_files(root, "main", include_working_tree=True)
            self.assertIn("api/schema/v2.json", changed)
            self.assertNotIn(".featctl/scratch.txt", changed)

            code, out, err = _run_cli(root, ["bundle", "FEAT-UNTRACKED", "--explain"])
            self.assertEqual(code, 0, err)
            data = json.loads(out)
            self.assertEqual(data["risk_tier"], "tier_2")
            self.assertIn("risk_explanation", data)
            self.assertEqual(data["risk_explanation"]["effective_tier"], "tier_2")
            self.assertTrue(any(m["file"] == "api/schema/v2.json" for m in data["risk_explanation"]["tier2_matches"]))

            # --committed-only ignores untracked working-tree files
            code, out, err = _run_cli(root, ["bundle", "FEAT-UNTRACKED", "--committed-only"])
            self.assertEqual(code, 0, err)
            self.assertEqual(json.loads(out)["risk_tier"], "tier_1")

    def test_new_worktree_and_learnings_loop(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._init_repo(root)
            _run_cli(root, ["init", "--forge", "local"])

            # Privacy scanner must block secret in learn note
            code, _, err = _run_cli(
                root,
                ["learn", "FEAT-SEC", "--note", "Use token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456"],
            )
            self.assertEqual(code, 1)
            self.assertIn("Privacy scanner blocked", err)

            # Valid learning is persisted and deduplicated
            note = "Always run wrangler tests with NODE_ENV=test"
            code, out, err = _run_cli(root, ["learn", "FEAT-MCP", "--category", "testing", "--note", note])
            self.assertEqual(code, 0, err)
            self.assertEqual(len(json.loads(out)["added"]), 1)

            code, out, err = _run_cli(root, ["learn", "FEAT-MCP", "--category", "testing", "--note", note])
            self.assertEqual(code, 0, err)
            self.assertEqual(len(json.loads(out)["added"]), 0)
            self.assertEqual(json.loads(out)["total_entries"], 1)

            code, out, err = _run_cli(root, ["learn", "--list"])
            self.assertEqual(code, 0, err)
            self.assertEqual(len(json.loads(out)["entries"]), 1)

            # featctl new --worktree creates isolated worktree and surfaces learnings
            code, out, err = _run_cli(
                root,
                [
                    "new",
                    "FEAT-WT",
                    "--title",
                    "Isolated Feature",
                    "--tier",
                    "2",
                    "--flag",
                    "WT_ENABLED",
                    "--worktree",
                ],
            )
            self.assertEqual(code, 0, err)
            created = json.loads(out)
            self.assertEqual(created["declared_tier"], "tier_2")
            self.assertEqual(created["feature_flag"], "WT_ENABLED")
            self.assertEqual(len(created["repo_learnings"]), 1)
            wt_path = Path(created["worktree_path"])
            self.assertTrue(wt_path.is_dir())
            self.assertTrue((wt_path / ".featctl/FEAT-WT/outcome.md").exists())

            # Running featctl inside .featctl/worktrees/<id> is allowed
            code, out, err = _run_cli(wt_path, ["preview", "FEAT-WT"])
            self.assertEqual(code, 0, err)
            self.assertEqual(json.loads(out)["preview"]["feature_flag"], "WT_ENABLED")

    def test_numbered_headings_and_invariant_matrix(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._init_repo(root)
            _run_cli(root, ["init", "--forge", "local"])
            _git(root, "add", ".")
            _git(root, "commit", "-m", "configure featctl")
            _git(root, "checkout", "-b", "feat/inv")

            fdir = root / ".featctl/FEAT-INV"
            fdir.mkdir(parents=True)
            outcome_path = fdir / "outcome.md"
            outcome_path.write_text(
                "# FEAT-INV: Invariant Matrix Demo\n\n"
                "## 1. Outcome\n"
                "1. Deliver safe endpoint.\n\n"
                "## 2. Invariants\n"
                "1. [INV-01] Reject unauthenticated requests with 401.\n"
                "2. [INV-02] Never leak admin email in public payloads.\n"
                "3. Auto numbered invariant.\n\n"
                "## 3. Non-Goals\n"
                "1. No billing changes.\n",
                encoding="utf-8",
            )
            parsed = parse_outcome(outcome_path, expected_id="FEAT-INV")
            self.assertEqual([i.id for i in parsed.invariant_items], ["INV-01", "INV-02", "INV-03"])

            (root / "tests").mkdir()
            (root / "tests/test_endpoint.py").write_text(
                "def test_auth():\n"
                "    # Covers INV-01\n"
                "    assert True\n",
                encoding="utf-8",
            )
            _git(root, "add", "tests/test_endpoint.py")
            _git(root, "commit", "-m", "test: cover INV-01")

            code, out, err = _run_cli(root, ["bundle", "FEAT-INV"])
            self.assertEqual(code, 0, err)
            data = json.loads(out)
            cov = data["invariant_coverage"]
            self.assertEqual(cov["total"], 3)
            self.assertEqual(cov["covered"], 1)
            uncovered = [row["id"] for row in cov["items"] if not row["covered"]]
            self.assertEqual(uncovered, ["INV-02", "INV-03"])

            # Verify PR Decision View renders Invariant Coverage Matrix
            bundle_json = json.loads((root / ".featctl/FEAT-INV/evidence-bundle.json").read_text(encoding="utf-8"))
            md = render_decision_markdown(bundle_json, "deadbeef")
            self.assertIn("Invariant Coverage Matrix", md)
            self.assertIn("`INV-01`", md)
            self.assertIn("`INV-02`", md)
            self.assertIn("tests/test_endpoint.py", md)

    def test_preview_smoke_command_and_flag_injection(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._init_repo(root)
            _run_cli(root, ["init", "--forge", "local"])
            _git(root, "add", ".")
            _git(root, "commit", "-m", "configure featctl")
            _git(root, "checkout", "-b", "feat/smoke")
            _run_cli(root, ["new", "FEAT-SMK", "--flag", "MY_NEW_FLAG"])

            # Smoke command verifies MY_NEW_FLAG=1, FEATCTL_PREVIEW_URL, and custom --env
            smoke_ok = (
                'test "$MY_NEW_FLAG" = "1" && '
                'test "$FEATCTL_FEATURE_FLAG" = "MY_NEW_FLAG" && '
                'test -n "$FEATCTL_PREVIEW_URL" && '
                'test "$CUSTOM_OPT" = "hello"'
            )
            code, out, err = _run_cli(
                root,
                ["preview", "FEAT-SMK", "--env", "CUSTOM_OPT=hello", "--smoke-command", smoke_ok],
            )
            self.assertEqual(code, 0, err)
            prev = json.loads(out)["preview"]
            self.assertEqual(prev["smoke_check"]["status"], "pass")

            # Failing smoke command returns non-zero and blocks bundle ready_to_ship
            code, _, err = _run_cli(root, ["preview", "FEAT-SMK", "--smoke-command", "echo boom >&2; exit 2"])
            self.assertEqual(code, 1)
            self.assertIn("smoke check failed", err)

            code, out, err = _run_cli(root, ["bundle", "FEAT-SMK"])
            self.assertEqual(code, 0, err)
            b = json.loads(out)
            self.assertFalse(b["ready_to_ship"])
            self.assertTrue(any("smoke check failed" in msg for msg in b["blockers"]))

    def test_env_aware_skip_locally_fail_in_ci_and_scoped_l2(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._init_repo(root)
            _run_cli(root, ["init", "--forge", "local"])

            # Configure l2_requires_env and scoped_test_map
            cfg = (root / ".featctl.toml").read_text(encoding="utf-8")
            cfg = cfg.replace('l2_command = ""', 'l2_command = "echo full-l2"')
            cfg = cfg.replace('l2_requires_env = []', 'l2_requires_env = ["CLOUD_SECRET_XYZ"]')
            cfg = cfg.replace(
                '[verification.scoped_test_map]',
                '[verification.scoped_test_map]\n"src/api/**" = "echo scoped-api-l2"\n"src/ledger/**" = "echo scoped-ledger-l2"',
            )
            (root / ".featctl.toml").write_text(cfg, encoding="utf-8")

            _git(root, "add", ".")
            _git(root, "commit", "-m", "configure featctl")
            _git(root, "checkout", "-b", "feat/env")
            (root / "src/api").mkdir(parents=True)
            (root / "src/api/handler.py").write_text("def handle(): return 200\n", encoding="utf-8")
            _git(root, "add", "src/api/handler.py")
            _git(root, "commit", "-m", "feat: api handler")

            _run_cli(root, ["new", "FEAT-ENV", "--tier", "1"])

            # Locally (CI unset, CLOUD_SECRET_XYZ unset): L2 reports skipped_env and does not fail Tier 1
            with mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop("CI", None)
                os.environ.pop("CLOUD_SECRET_XYZ", None)
                code, out, err = _run_cli(root, ["bundle", "FEAT-ENV"])
                self.assertEqual(code, 0, err)
                bundle_data = json.loads((root / ".featctl/FEAT-ENV/evidence-bundle.json").read_text(encoding="utf-8"))
                self.assertEqual(bundle_data["verification"]["l2_invariants_property_tests"]["status"], "skipped_env")
                self.assertTrue(bundle_data["ready_to_ship"])

            # In CI (CI=true, CLOUD_SECRET_XYZ unset): L2 must strictly fail
            with mock.patch.dict(os.environ, {"CI": "true"}, clear=False):
                os.environ.pop("CLOUD_SECRET_XYZ", None)
                code, out, err = _run_cli(root, ["bundle", "FEAT-ENV"])
                self.assertEqual(code, 0, err)
                bundle_data = json.loads((root / ".featctl/FEAT-ENV/evidence-bundle.json").read_text(encoding="utf-8"))
                self.assertEqual(bundle_data["verification"]["l2_invariants_property_tests"]["status"], "fail")
                self.assertFalse(bundle_data["ready_to_ship"])

            # Scoped L2 resolves matched command on Tier 1 when env is present
            code, out, err = _run_cli(
                root,
                ["bundle", "FEAT-ENV", "--scoped"],
                extra_env={"CLOUD_SECRET_XYZ": "ok"},
            )
            self.assertEqual(code, 0, err)
            bundle_data = json.loads((root / ".featctl/FEAT-ENV/evidence-bundle.json").read_text(encoding="utf-8"))
            self.assertEqual(bundle_data["verification"]["l2_invariants_property_tests"]["status"], "pass")
            self.assertTrue(bundle_data["verification"]["l2_invariants_property_tests"]["scoped"])
            self.assertTrue(bundle_data["ready_to_ship"])

            # Tier 3 must reject scoped L2 for ready_to_ship
            (root / "src/ledger").mkdir(parents=True)
            (root / "src/ledger/tx.py").write_text("def tx(): return 1\n", encoding="utf-8")
            _git(root, "add", "src/ledger/tx.py")
            _git(root, "commit", "-m", "feat: ledger tx")
            _run_cli(root, ["preview", "FEAT-ENV", "--approve", "--approver", "human:devin"])
            code, out, err = _run_cli(
                root,
                [
                    "bundle",
                    "FEAT-ENV",
                    "--scoped",
                    "--checker-approve",
                    "--checker",
                    "checker:independent",
                ],
                extra_env={"CLOUD_SECRET_XYZ": "ok"},
            )
            self.assertEqual(code, 0, err)
            b = json.loads(out)
            self.assertEqual(b["risk_tier"], "tier_3")
            self.assertFalse(b["ready_to_ship"])
            self.assertTrue(any("full (non-scoped) L2" in msg for msg in b["blockers"]))


if __name__ == "__main__":
    unittest.main()
