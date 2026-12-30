"""End-to-end CLI tests across init, preview, bundle, and ship on a real Git repo."""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from featctl.cli import main


def _git(cwd: Path, *args: str) -> str:
    proc = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=True)
    return proc.stdout.strip()


def _run_cli(cwd: Path, argv: list[str]) -> tuple[int, str, str]:
    old_cwd = Path.cwd()
    stdout_buf = io.StringIO()
    stderr_buf = io.StringIO()
    try:
        os.chdir(cwd)
        with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
            code = main(argv)
    finally:
        os.chdir(old_cwd)
    return code, stdout_buf.getvalue(), stderr_buf.getvalue()


class TestCliEndToEnd(unittest.TestCase):
    def _init_repo(self, root: Path) -> None:
        _git(root, "init", "-b", "main")
        _git(root, "config", "user.name", "Alice")
        _git(root, "config", "user.email", "alice@example.com")
        (root / "README.md").write_text("# Demo\n", encoding="utf-8")
        _git(root, "add", "README.md")
        _git(root, "commit", "-m", "init")

    def test_tier1_full_flow_and_skill_install(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._init_repo(root)

            code, out, err = _run_cli(root, ["init", "--runtime", "codex", "--forge", "local"])
            self.assertEqual(code, 0, err)
            data = json.loads(out)
            self.assertEqual(data["skill_installed"], ".codex/prompts/featctl")
            self.assertTrue((root / ".codex/prompts/featctl/SKILL.md").exists())
            self.assertTrue((root / ".codex/prompts/featctl/roles/checker.md").exists())

            self.assertTrue((root / ".codex/prompts/featctl/references/verification.md").exists())
            _git(root, "add", ".")
            _git(root, "commit", "-m", "configure featctl")
            _git(root, "checkout", "-b", "feat/101")
            (root / "src").mkdir()
            (root / "src/banner.py").write_text("BANNER = 'hello'\n", encoding="utf-8")
            _git(root, "add", "src/banner.py")
            _git(root, "commit", "-m", "feat: add banner")

            code, out, err = _run_cli(root, ["preview", "FEAT-101", "--title", "Add Banner"])
            self.assertEqual(code, 0, err)
            self.assertTrue((root / ".featctl/FEAT-101/outcome.md").exists())

            code, out, err = _run_cli(root, ["bundle", "FEAT-101"])
            self.assertEqual(code, 0, err)
            b = json.loads(out)
            self.assertEqual(b["risk_tier"], "tier_1")
            self.assertTrue(b["ready_to_ship"])

            code, out, err = _run_cli(root, ["ship", "FEAT-101"])
            self.assertEqual(code, 0, err)
            shipped = json.loads(out)
            self.assertEqual(shipped["provider"], "local")
            self.assertTrue((root / ".featctl/FEAT-101/ship-receipt.json").exists())

    def test_tier3_gates_and_commit_invalidation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._init_repo(root)

            _run_cli(root, ["init", "--forge", "local"])
            # Configure L2 invariant command for Tier 3
            cfg = (root / ".featctl.toml").read_text(encoding="utf-8").replace(
                'l2_command = ""', 'l2_command = "echo ok"'
            )
            (root / ".featctl.toml").write_text(cfg, encoding="utf-8")

            _git(root, "add", ".")
            _git(root, "commit", "-m", "configure featctl")
            _git(root, "checkout", "-b", "feat/ledger")
            (root / "src/ledger").mkdir(parents=True)
            (root / "src/ledger/post.py").write_text("def post(): return 1\n", encoding="utf-8")
            _git(root, "add", "src/ledger/post.py")
            _git(root, "commit", "-m", "feat: update ledger")

            # Without Design Approval or Checker -> bundle blocks Tier 3 on both gates
            _run_cli(root, ["preview", "FEAT-300", "--title", "Ledger Update"])
            code, out, _ = _run_cli(root, ["bundle", "FEAT-300"])
            self.assertEqual(code, 0)
            b = json.loads(out)
            self.assertEqual(b["risk_tier"], "tier_3")
            self.assertFalse(b["ready_to_ship"])
            self.assertEqual(len(b["blockers"]), 2)
            self.assertTrue(any("Design Alignment approval" in msg for msg in b["blockers"]))
            self.assertTrue(any("Independent Checker approval" in msg for msg in b["blockers"]))

            # Ship must fail when blockers exist
            code, _, err = _run_cli(root, ["ship", "FEAT-300"])
            self.assertEqual(code, 1)
            self.assertIn("Cannot ship", err)

            # Design Approval alone is still blocked until Independent Checker approves
            _run_cli(root, ["preview", "FEAT-300", "--stage", "design", "--approve", "--approver", "human:devin"])
            code, out, err = _run_cli(root, ["bundle", "FEAT-300"])
            self.assertEqual(code, 0, err)
            b = json.loads(out)
            self.assertFalse(b["ready_to_ship"])
            self.assertTrue(any("Independent Checker approval" in msg for msg in b["blockers"]))

            # Independent Checker audits Builder-rationale-free pack and approves -> ready_to_ship = True
            code, pack_out, err = _run_cli(root, ["check", "FEAT-300", "--pack"])
            self.assertEqual(code, 0, err)
            pack_sha = json.loads(pack_out)["pack_sha256"]
            code, _, err = _run_cli(
                root,
                [
                    "check",
                    "FEAT-300",
                    "--verdict",
                    "approve",
                    "--actor",
                    "checker:independent",
                    "--pack-sha",
                    pack_sha,
                    "--check",
                    json.dumps({"inv": "INV-01", "case": "ledger_post_balance", "status": "pass", "observed": "returns 1"}),
                ],
            )
            self.assertEqual(code, 0, err)

            code, out, err = _run_cli(root, ["bundle", "FEAT-300"])
            self.assertEqual(code, 0, err)
            self.assertTrue(json.loads(out)["ready_to_ship"])

            # New commit must invalidate existing bundle on ship (and mark Checker review stale)
            (root / "src/ledger/post.py").write_text("def post(): return 2\n", encoding="utf-8")
            _git(root, "add", "src/ledger/post.py")
            _git(root, "commit", "-m", "fix: tweak return value")

            code, _, err = _run_cli(root, ["ship", "FEAT-300"])
            self.assertEqual(code, 1)
            self.assertIn("Stale evidence bundle", err)
            code, out, err = _run_cli(root, ["bundle", "FEAT-300"])
            self.assertEqual(code, 0, err)
            b = json.loads(out)
            self.assertFalse(b["ready_to_ship"])
            self.assertEqual(b["checker_verdict"], "stale")

    def test_blocks_self_approval_base_branch_and_privacy_leak(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._init_repo(root)
            _run_cli(root, ["init", "--forge", "local"])
            _run_cli(root, ["preview", "FEAT-400", "--title", "Guard Test"])

            # Self-approval must be rejected immediately
            code, _, err = _run_cli(
                root,
                ["bundle", "FEAT-400", "--checker-approve", "--checker", "builder:Alice"],
            )
            self.assertEqual(code, 1)
            self.assertIn("distinct from Product Builder", err)

            _git(root, "add", ".")
            _git(root, "commit", "-m", "configure featctl")
            # Shipping directly from base branch 'main' must be rejected
            code, _, err = _run_cli(root, ["bundle", "FEAT-400"])
            self.assertEqual(code, 0, err)
            code, _, err = _run_cli(root, ["ship", "FEAT-400"])
            self.assertEqual(code, 1)
            self.assertIn("Refusing to ship from base branch", err)

            # Privacy leak inside outcome.md must block outbound ship
            _git(root, "checkout", "-b", "feat/400")
            (root / "src").mkdir()
            (root / "src/a.py").write_text("x = 1\n", encoding="utf-8")
            _git(root, "add", "src/a.py")
            _git(root, "commit", "-m", "feat: a")
            outcome_file = root / ".featctl/FEAT-400/outcome.md"
            outcome_file.write_text(
                "# FEAT-400: Leak\n\n## Outcome\n1. Token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456\n\n## Invariants\n1. Keep safe\n",
                encoding="utf-8",
            )
            code, _, err = _run_cli(root, ["bundle", "FEAT-400"])
            self.assertEqual(code, 0, err)
            code, _, err = _run_cli(root, ["ship", "FEAT-400", "--dry-run"])
            self.assertEqual(code, 1)
            self.assertIn("Privacy scanner blocked", err)


if __name__ == "__main__":
    unittest.main()
