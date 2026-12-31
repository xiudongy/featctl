"""Focused tests for v0.8.0: incremental Checker, unified invariant matrix, warnings, fresh base, and merge/migration preflight."""

from __future__ import annotations

import contextlib
import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from featctl.cli import main


class TestV08WorkflowHardening(unittest.TestCase):
    def _git(self, cwd: Path, *args: str) -> str:
        return subprocess.run(
            ["git", *args], cwd=cwd, check=True, capture_output=True, text=True
        ).stdout.strip()

    def _commit(self, cwd: Path, msg: str) -> str:
        self._git(cwd, "add", ".")
        self._git(cwd, "commit", "-m", msg)
        return self._git(cwd, "rev-parse", "HEAD")

    def _cli(self, cwd: Path, *args: str, error: str = "") -> dict:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.chdir(cwd), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = main(list(args))
        self.assertEqual(code, 1 if error else 0, f"stdout={out.getvalue()}\nstderr={err.getvalue()}")
        if error:
            self.assertIn(error, err.getvalue())
            return {}
        return json.loads(out.getvalue())

    def test_incremental_checker_generic_prompt_unified_matrix_and_warnings(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self._git(root, "init", "-b", "main")
        self._git(root, "config", "user.name", "Alice")
        self._git(root, "config", "user.email", "alice@example.com")
        self._cli(root, "init", "--forge", "local")
        self._commit(root, "init")
        self._git(root, "checkout", "-b", "feat/sandbox")
        self._cli(root, "new", "SB-1", "--tier", "2", "--title", "Sandbox Guide")
        fdir = root / ".featctl/SB-1"
        (fdir / "outcome.md").write_text(
            "# SB-1: Sandbox Guide\n\n## Outcome\n1. Renders markdown safely.\n\n"
            "## Invariants\n1. [INV-01] Preserves ampersand links.\n2. [INV-02] Zero storage calls.\n\n"
            "## Non-Goals\n1. No external CDN.\n\n## Verification\n- [INV-01] Render link.\n\n"
            "## Risk & Rollout\n- Declared Risk Tier: Tier 2\n",
            encoding="utf-8",
        )
        self._cli(root, "preview", "SB-1", "--stage", "design", "--approve", "--approver", "human:devin")
        (root / "app.py").write_text("url = 'v1'\n", encoding="utf-8")
        commit1 = self._commit(root, "feat: v1")

        # Unconfigured L1/L2/L3 + 0% invariants -> explicit warnings (never silent greenwash)
        b0 = self._cli(root, "bundle", "SB-1")
        self.assertTrue(b0["ready_to_ship"])
        self.assertTrue(any("all unconfigured" in w for w in b0["warnings"]))
        self.assertTrue(any("0% of declared invariants" in w for w in b0["warnings"]))

        # Round 1 pack: generic prompt (no hardcoded unstar bias), no incremental block yet
        pack1 = self._cli(root, "check", "SB-1", "--pack")
        self.assertNotIn("incremental_diff_path", pack1)
        prompt1 = (fdir / "checker-prompt.md").read_text(encoding="utf-8")
        self.assertNotIn("unstar", prompt1)
        self.assertIn("Boundaries & Input Safety", prompt1)

        self._cli(
            root, "check", "SB-1", "--verdict", "request_changes", "--actor", "checker:r1",
            "--pack-sha", pack1["pack_sha256"],
            "--finding", json.dumps({"severity": "P1", "invariant": "INV-01", "location": "app.py:1", "summary": "Double-escaped &"}),
        )

        # Builder fixes on commit 2 -> Round 2 pack auto-emits incremental diff + prior findings
        (root / "app.py").write_text("url = 'v2'\n", encoding="utf-8")
        self._commit(root, "fix: ampersand")
        pack2 = self._cli(root, "check", "SB-1", "--pack")
        self.assertEqual(pack2["incremental_diff_path"], ".featctl/SB-1/checker-incremental.patch")
        self.assertIn("+url = 'v2'", (fdir / "checker-incremental.patch").read_text(encoding="utf-8"))
        pack2_obj = json.loads((fdir / "checker-pack.json").read_text(encoding="utf-8"))
        self.assertEqual(pack2_obj["incremental"]["previous_commit_sha"], commit1)
        self.assertEqual(len(pack2_obj["incremental"]["prior_findings"]), 1)
        self.assertIn("## Incremental Follow-up Round", (fdir / "checker-prompt.md").read_text(encoding="utf-8"))

        # Checker approves with INV probes -> unified invariant_coverage hits 2/2
        self._cli(
            root, "check", "SB-1", "--verdict", "approve", "--actor", "checker:r2",
            "--pack-sha", pack2["pack_sha256"],
            "--check", json.dumps({"inv": "INV-01", "case": "amp_probe", "status": "pass", "observed": "ok"}),
            "--check", json.dumps({"inv": "INV-02", "case": "csp_probe", "status": "pass", "observed": "ok"}),
        )
        b1 = self._cli(root, "bundle", "SB-1")
        self.assertEqual(b1["invariant_coverage"]["covered"], 2)
        md = self._cli(root, "ship", "SB-1", "--dry-run")["body"]
        self.assertIn("### Warnings", md)
        self.assertIn("`amp_probe`", md)

    def test_fresh_remote_base_and_merge_migration_preflight(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base_tmp = Path(tmp.name).resolve()
        bare = base_tmp / "origin.git"
        self._git(base_tmp, "init", "--bare", "-b", "main", str(bare))

        repo = base_tmp / "repo"
        self._git(base_tmp, "clone", str(bare), str(repo))
        self._git(repo, "checkout", "-b", "main")
        self._git(repo, "config", "user.name", "Alice")
        self._git(repo, "config", "user.email", "alice@example.com")
        self._cli(repo, "init", "--forge", "local")
        (repo / "migrations").mkdir()
        (repo / "migrations/0012_legacy_a.sql").write_text("SELECT 1;\n", encoding="utf-8")
        (repo / "migrations/0012_legacy_b.sql").write_text("SELECT 2;\n", encoding="utf-8")
        self._commit(repo, "init with untouched legacy duplicate 0012")
        self._git(repo, "push", "-u", "origin", "main")

        peer = base_tmp / "peer"
        self._git(base_tmp, "clone", str(bare), str(peer))
        self._git(peer, "config", "user.name", "Bob")
        self._git(peer, "config", "user.email", "bob@example.com")
        (peer / "upstream.txt").write_text("new on origin/main\n", encoding="utf-8")
        self._commit(peer, "feat: upstream advance")
        self._git(peer, "push", "origin", "main")

        # new --worktree fetches origin/main automatically
        created = self._cli(repo, "new", "MIG-1", "--tier", "2", "--worktree")
        wt = Path(created["worktree_path"])
        self.assertTrue(created["base_resolution"]["fetched"])
        self.assertEqual(created["base_resolution"]["resolved_base"], "origin/main")
        self.assertTrue((wt / "upstream.txt").is_file())

        fdir = wt / ".featctl/MIG-1"
        (fdir / "outcome.md").write_text(
            "# MIG-1: Add column\n\n## Outcome\n1. Adds column.\n\n## Invariants\n1. [INV-01] Unique seq.\n\n"
            "## Non-Goals\n1. None.\n\n## Verification\n- [INV-01] Check.\n\n## Risk & Rollout\n- Declared Risk Tier: Tier 2\n",
            encoding="utf-8",
        )
        self._cli(wt, "preview", "MIG-1", "--stage", "design", "--approve", "--approver", "human:devin")
        (wt / "migrations/0029_template.sql").write_text("ALTER TABLE a ADD COLUMN t TEXT;\n", encoding="utf-8")
        self._commit(wt, "feat: add 0029_template")

        # Untouched legacy 0012 duplicates on main must NOT trigger false positive
        self.assertEqual(self._cli(wt, "bundle", "MIG-1")["merge_preflight"]["status"], "pass")

        # Peer lands 0029_stars.sql on origin/main -> collision caught immediately
        (peer / "migrations/0029_stars.sql").write_text("CREATE TABLE stars (id TEXT);\n", encoding="utf-8")
        self._commit(peer, "feat: 0029_stars")
        self._git(peer, "push", "origin", "main")
        self._git(wt, "fetch", "origin", "main")
        b_col = self._cli(wt, "bundle", "MIG-1")
        self.assertEqual(b_col["merge_preflight"]["status"], "fail")
        self.assertEqual(b_col["merge_preflight"]["migration_collisions"][0]["prefix"], "0029")
        self.assertFalse(b_col["ready_to_ship"])

        # Fix migration to 0030, then verify real merge-tree file conflict detection
        self._git(wt, "mv", "migrations/0029_template.sql", "migrations/0030_template.sql")
        (wt / "shared.txt").write_text("branch edit\n", encoding="utf-8")
        self._commit(wt, "chore: 0030 + shared.txt")
        (peer / "shared.txt").write_text("main conflicting edit\n", encoding="utf-8")
        self._commit(peer, "feat: conflicting shared.txt")
        self._git(peer, "push", "origin", "main")
        self._git(wt, "fetch", "origin", "main")
        b_conf = self._cli(wt, "bundle", "MIG-1")
        self.assertIn("shared.txt", b_conf["merge_preflight"]["conflict_files"])
        self.assertFalse(b_conf["ready_to_ship"])


if __name__ == "__main__":
    unittest.main()
