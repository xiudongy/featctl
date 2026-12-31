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

        # P1-2 regression: Round 2 request_changes + re-running check --pack on SAME commit MUST stay idempotent and blocked!
        self._cli(
            root, "check", "SB-1", "--verdict", "request_changes", "--actor", "checker:r2-reject",
            "--pack-sha", pack2["pack_sha256"],
            "--finding", json.dumps({"severity": "P1", "invariant": "INV-01", "summary": "Still broken"}),
        )
        b_blocked = self._cli(root, "bundle", "SB-1")
        self.assertFalse(b_blocked["ready_to_ship"])

        pack2_repeat = self._cli(root, "check", "SB-1", "--pack")
        self.assertEqual(pack2_repeat["pack_sha256"], pack2["pack_sha256"])
        self.assertEqual(pack2_repeat["incremental_diff_path"], pack2["incremental_diff_path"])
        b_still_blocked = self._cli(root, "bundle", "SB-1")
        self.assertFalse(b_still_blocked["ready_to_ship"])
        self.assertEqual(b_still_blocked["checker_verdict"], "request_changes")
        self._cli(root, "ship", "SB-1", "--dry-run", error="Independent Checker requested changes")

        # Defense-in-depth: even if checker-pack.json is deleted on disk, same-HEAD request_changes STILL blocks!
        (fdir / "checker-pack.json").unlink()
        b_deleted_pack = self._cli(root, "bundle", "SB-1")
        self.assertFalse(b_deleted_pack["ready_to_ship"])
        self._cli(root, "ship", "SB-1", "--dry-run", error="Independent Checker requested changes")

        # Now commit fix 3 and approve -> unblocked and unified invariant_coverage hits 2/2
        (root / "app.py").write_text("url = 'v3'\n", encoding="utf-8")
        self._commit(root, "fix: final ampersand fix")
        pack3 = self._cli(root, "check", "SB-1", "--pack")
        self._cli(
            root, "check", "SB-1", "--verdict", "approve", "--actor", "checker:r3",
            "--pack-sha", pack3["pack_sha256"],
            "--check", json.dumps({"inv": "INV-01", "case": "amp_probe", "status": "pass", "observed": "ok"}),
            "--check", json.dumps({"inv": "INV-02", "case": "csp_probe", "status": "pass", "observed": "ok"}),
        )
        b1 = self._cli(root, "bundle", "SB-1")
        self.assertTrue(b1["ready_to_ship"], b1["blockers"])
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

        # new --worktree fetches origin/main automatically AND persists resolved base across check/bundle/ship!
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
        # P2-1: paired golang-migrate .up.sql + .down.sql must NOT false-positive as duplicate migration
        (wt / "migrations/0029_template.up.sql").write_text("ALTER TABLE a ADD COLUMN t TEXT;\n", encoding="utf-8")
        (wt / "migrations/0029_template.down.sql").write_text("ALTER TABLE a DROP COLUMN t;\n", encoding="utf-8")
        self._commit(wt, "feat: add 0029_template up/down pair")

        # P1-1 regression: check/bundle must diff against persisted origin/main (NOT stale local main -> no upstream.txt leak!)
        pack_wt = self._cli(wt, "check", "MIG-1", "--pack")
        pack_wt_obj = json.loads((fdir / "checker-pack.json").read_text(encoding="utf-8"))
        self.assertEqual(pack_wt_obj["base_ref"], "origin/main")
        self.assertNotIn("upstream.txt", pack_wt_obj["changed_files"])
        self.assertTrue(pack_wt["pack_sha256"])

        # Untouched legacy 0012 duplicates AND paired 0029 up/down must pass preflight + verify_remote!
        b_ok = self._cli(wt, "bundle", "MIG-1")
        self.assertEqual(b_ok["merge_preflight"]["status"], "pass")
        self.assertTrue(b_ok["ready_to_ship"], b_ok["blockers"])
        self._git(wt, "push", "-u", "origin", "feat/mig-1")
        bundle_obj = json.loads((fdir / "evidence-bundle.json").read_text(encoding="utf-8"))
        snap = bundle_obj["verification"]["snapshot"]
        from featctl.forge import verify_remote
        verify_remote(wt, "feat/mig-1", snap["base_ref"], snap["head"], snap["merge_base"])

        # P2-2 regression: Unicode filename collision (0029_新表.sql vs 0029_template.up.sql) caught via -z!
        (peer / "migrations/0029_新表.sql").write_text("CREATE TABLE stars (id TEXT);\n", encoding="utf-8")
        self._commit(peer, "feat: 0029_新表")
        self._git(peer, "push", "origin", "main")
        self._git(wt, "fetch", "origin", "main")
        b_col = self._cli(wt, "bundle", "MIG-1")
        self.assertEqual(b_col["merge_preflight"]["status"], "fail")
        self.assertEqual(b_col["merge_preflight"]["migration_collisions"][0]["prefix"], "0029")
        self.assertFalse(b_col["ready_to_ship"])

        # P1-3 regression: conflicting file literally named CONFLICT.md MUST populate conflict_files AND block!
        self._git(wt, "mv", "migrations/0029_template.up.sql", "migrations/0030_template.up.sql")
        self._git(wt, "mv", "migrations/0029_template.down.sql", "migrations/0030_template.down.sql")
        (wt / "CONFLICT.md").write_text("branch edit\n", encoding="utf-8")
        self._commit(wt, "chore: 0030 + CONFLICT.md")
        (peer / "CONFLICT.md").write_text("main conflicting edit\n", encoding="utf-8")
        self._commit(peer, "feat: conflicting CONFLICT.md")
        self._git(peer, "push", "origin", "main")
        self._git(wt, "fetch", "origin", "main")
        b_conf = self._cli(wt, "bundle", "MIG-1")
        self.assertEqual(b_conf["merge_preflight"]["status"], "fail")
        self.assertIn("CONFLICT.md", b_conf["merge_preflight"]["conflict_files"])
        self.assertFalse(b_conf["ready_to_ship"])

        # P1-3 fallback blocker: merge_preflight status=fail with empty lists MUST still block shipping!
        from featctl.bundle import evaluate_ship_gates
        blockers = evaluate_ship_gates(
            "tier_1",
            {},
            {"merge_preflight": {"status": "fail", "target_ref": "origin/main", "conflict_files": [], "migration_collisions": []}},
        )
        self.assertTrue(any("Merge preflight failed" in b for b in blockers))

    def test_sha256_git_repo_migration_collision(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self._git(root, "init", "--object-format=sha256", "-b", "main")
        self._git(root, "config", "user.name", "Alice")
        self._git(root, "config", "user.email", "alice@example.com")
        (root / "migrations").mkdir()
        (root / "migrations/001_init.sql").write_text("SELECT 1;\n", encoding="utf-8")
        self._commit(root, "init sha256 repo")
        self._git(root, "checkout", "-b", "feat/sha256-mig")
        (root / "migrations/001_新表.sql").write_text("SELECT 2;\n", encoding="utf-8")
        head = self._commit(root, "feat: colliding unicode migration in sha256 repo")
        self.assertEqual(len(head), 64)
        from featctl.forge import git_changed_files, git_check_merge_and_migrations
        changed = git_changed_files(root, "main", include_working_tree=False)
        self.assertEqual(changed, ["migrations/001_新表.sql"])
        pf = git_check_merge_and_migrations(
            root, base_ref="main", head_sha=head, changed_files=changed, migration_paths=("migrations/**",)
        )
        self.assertEqual(pf["status"], "fail")
        self.assertEqual(pf["migration_collisions"][0]["prefix"], "001")


if __name__ == "__main__":
    unittest.main()
