"""Tests for v0.8.0 improvements: init --detect, incremental Checker, routed probes, pack verification, and git preflight."""

from __future__ import annotations

import contextlib
import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from featctl.cli import main
from featctl.config import load_settings


class TestV08WorkflowHardening(unittest.TestCase):
    def _make_repo(self) -> Path:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self._git(root, "init", "-b", "main")
        self._git(root, "config", "user.name", "Alice")
        self._git(root, "config", "user.email", "alice@example.com")
        return root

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

    def test_init_detect_node_monorepo_and_python_profiles(self) -> None:
        node_root = self._make_repo()
        (node_root / "pnpm-lock.yaml").write_text("lockfileVersion: '9.0'\n", encoding="utf-8")
        (node_root / "package.json").write_text(
            json.dumps(
                {
                    "name": "demo-mono",
                    "scripts": {
                        "check:boundary": "node scripts/check-boundary.mjs",
                        "typecheck": "pnpm -r typecheck",
                        "test": "pnpm -r test",
                        "test:template-smoke": "node scripts/smoke.mjs",
                    },
                }
            ),
            encoding="utf-8",
        )
        (node_root / "packages/core").mkdir(parents=True)
        (node_root / "packages/core/package.json").write_text(
            json.dumps({"name": "@demo/core", "scripts": {"test": "vitest run"}}),
            encoding="utf-8",
        )
        (node_root / "packages/storage/migrations").mkdir(parents=True)

        res = self._cli(node_root, "init", "--detect", "--enforce-checker", "--forge", "local")
        self.assertTrue(res["config_written"])
        self.assertEqual(res["detected"]["ecosystem"], "node (pnpm)")
        self.assertIn("pnpm run check:boundary", res["detected"]["l1_command"])
        self.assertIn("pnpm run typecheck", res["detected"]["l1_command"])
        self.assertEqual(res["detected"]["l2_command"], "pnpm run test")
        self.assertEqual(res["detected"]["l3_e2e_command"], "pnpm run test:template-smoke")
        self.assertEqual(
            res["detected"]["scoped_test_map"]["packages/core/**"],
            "pnpm --filter @demo/core test",
        )
        self.assertIn("packages/storage/migrations/**", res["detected"]["migration_paths"])

        settings = load_settings(node_root)
        self.assertTrue(settings.verification.require_configured_for_tier2)
        self.assertTrue(settings.checker.enforce)
        self.assertTrue(settings.checker.run_verification)
        self.assertIn("packages/storage/migrations/**", settings.verification.migration_paths)

        # Python auto-detection
        py_root = self._make_repo()
        (py_root / "uv.lock").write_text("", encoding="utf-8")
        (py_root / "pyproject.toml").write_text(
            '[project]\nname = "demo"\n[project.optional-dependencies]\ndev = ["pytest", "ruff", "pyright"]\n',
            encoding="utf-8",
        )
        py_res = self._cli(py_root, "init", "--detect", "--forge", "local")
        self.assertEqual(py_res["detected"]["ecosystem"], "python")
        self.assertEqual(py_res["detected"]["l1_command"], "uv run ruff check . && uv run pyright")
        self.assertEqual(py_res["detected"]["l2_command"], "uv run pytest -q")

    def test_incremental_checker_pack_routed_probes_and_machine_verification_reuse(self) -> None:
        root = self._make_repo()
        marker = root / ".run-count"
        (root / ".featctl.toml").write_text(
            'version = 2\n'
            '[forge]\nprovider = "local"\nauto_merge = "off"\nbase_branch = "main"\n'
            '[verification]\n'
            f'l1_command = "python3 -c \'import pathlib; p=pathlib.Path(\\"{marker}\\"); p.write_text(str(int(p.read_text())+1 if p.exists() else 1))\'"\n'
            'l2_command = "true"\n'
            'require_configured_for_tier2 = true\n'
            '[checker]\nrun_verification = false\n',
            encoding="utf-8",
        )
        (root / ".gitignore").write_text(".featctl/\n.run-count\n", encoding="utf-8")
        self._commit(root, "init")
        self._git(root, "checkout", "-b", "feat/template-ui")
        self._cli(root, "new", "UI-1", "--tier", "2", "--title", "Sandbox Guide Shell")
        fdir = root / ".featctl/UI-1"
        (fdir / "outcome.md").write_text(
            "# UI-1: Sandbox Guide Shell\n\n"
            "## Outcome\n"
            "1. Renders markdown safely inside a CSP sandbox.\n\n"
            "## Invariants\n"
            "1. [INV-01] Escapes HTML and preserves ampersand query params.\n"
            "2. [INV-02] Zero localStorage calls under strict CSP.\n\n"
            "## Non-Goals\n"
            "1. No external CDN runtime.\n\n"
            "## Verification\n"
            "- [INV-01] Render link with & in sandbox.\n"
            "- [INV-02] Load guide under strict CSP with 0 console errors.\n\n"
            "## Risk & Rollout\n"
            "- Declared Risk Tier: Tier 2\n",
            encoding="utf-8",
        )
        self._cli(root, "preview", "UI-1", "--stage", "design", "--approve", "--approver", "human:devin")
        (root / "apps/app/pages").mkdir(parents=True)
        (root / "apps/app/pages/guide.html").write_text("<h1>v1</h1>\n", encoding="utf-8")
        (fdir / "artifacts").mkdir(parents=True)
        (fdir / "artifacts/shot.png").write_bytes(b"\x89PNG\r\n\x1a\n1234")
        commit1 = self._commit(root, "feat: v1 shell")

        # Round 1 pack with --verify routes ui_web (no hardcoded unstar bias!) and embeds machine verification
        pack1 = self._cli(root, "check", "UI-1", "--pack", "--verify")
        self.assertIn("ui_web", pack1["routed_probe_domains"])
        self.assertNotIn("incremental_diff_path", pack1)
        self.assertEqual(marker.read_text(encoding="utf-8"), "1")
        prompt1 = (fdir / "checker-prompt.md").read_text(encoding="utf-8")
        self.assertIn("UI, Templates & Browser Sandbox", prompt1)
        self.assertIn("Machine Verification Snapshot", prompt1)
        self.assertNotIn("unstar", prompt1)

        # Round 1 Checker requests changes
        self._cli(
            root,
            "check",
            "UI-1",
            "--verdict",
            "request_changes",
            "--actor",
            "checker:r1",
            "--pack-sha",
            pack1["pack_sha256"],
            "--finding",
            json.dumps(
                {
                    "severity": "P1",
                    "invariant": "INV-01",
                    "location": "apps/app/pages/guide.html:1",
                    "summary": "Double-escaped ampersand in query link",
                    "repro": "Render [a](https://example.com/?x=1&y=2)",
                }
            ),
        )

        # Builder fixes finding on commit 2
        (root / "apps/app/pages/guide.html").write_text("<h1>v2 fixed</h1>\n", encoding="utf-8")
        self._commit(root, "fix: ampersand escaping")

        # Round 2 pack auto-emits incremental diff + prior findings
        pack2 = self._cli(root, "check", "UI-1", "--pack", "--verify")
        self.assertEqual(pack2["incremental_diff_path"], ".featctl/UI-1/checker-incremental.patch")
        self.assertEqual(marker.read_text(encoding="utf-8"), "2")
        pack2_obj = json.loads((fdir / "checker-pack.json").read_text(encoding="utf-8"))
        self.assertEqual(pack2_obj["incremental"]["previous_commit_sha"], commit1)
        self.assertEqual(pack2_obj["incremental"]["incremental_changed_files"], ["apps/app/pages/guide.html"])
        self.assertEqual(len(pack2_obj["incremental"]["prior_findings"]), 1)
        inc_patch = (fdir / "checker-incremental.patch").read_text(encoding="utf-8")
        self.assertIn("-<h1>v1</h1>", inc_patch)
        self.assertIn("+<h1>v2 fixed</h1>", inc_patch)
        prompt2 = (fdir / "checker-prompt.md").read_text(encoding="utf-8")
        self.assertIn("## Incremental Follow-up Round", prompt2)
        self.assertIn("Double-escaped ampersand in query link", prompt2)

        # --full disables incremental block
        full_pack = self._cli(root, "check", "UI-1", "--pack", "--full")
        self.assertNotIn("incremental_diff_path", full_pack)

        # Re-pack with --verify so bundle can reuse machine verification cleanly
        pack3 = self._cli(root, "check", "UI-1", "--pack", "--verify")
        self.assertEqual(marker.read_text(encoding="utf-8"), "3")

        # Round 2 Checker approves with probes covering INV-01 and INV-02
        self._cli(
            root,
            "check",
            "UI-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:r2",
            "--pack-sha",
            pack3["pack_sha256"],
            "--check",
            json.dumps({"inv": "INV-01", "case": "query_link_probe", "status": "pass", "observed": "ok"}),
            "--check",
            json.dumps({"inv": "INV-02", "case": "csp_sandbox_probe", "status": "pass", "observed": "ok"}),
        )

        # Bundle with --reuse-pack-verification does NOT increment marker (still 3!) and reports 2/2 invariant coverage
        bundle = self._cli(root, "bundle", "UI-1", "--reuse-pack-verification")
        self.assertEqual(marker.read_text(encoding="utf-8"), "3")
        self.assertTrue(bundle["ready_to_ship"], bundle["blockers"])
        self.assertEqual(bundle["invariant_coverage"]["covered"], 2)
        self.assertEqual(bundle["invariant_coverage"]["total"], 2)
        self.assertEqual(bundle["warnings"], [])
        md = self._cli(root, "ship", "UI-1", "--dry-run")["body"]
        self.assertIn("`query_link_probe`", md)
        self.assertIn("`csp_sandbox_probe`", md)

    def test_unconfigured_tier2_warnings_and_strict_gate(self) -> None:
        root = self._make_repo()
        self._cli(root, "init", "--forge", "local")
        self._commit(root, "init")
        self._git(root, "checkout", "-b", "feat/warn")
        self._cli(root, "new", "W-1", "--tier", "2", "--title", "Unconfigured Repo")
        fdir = root / ".featctl/W-1"
        (fdir / "outcome.md").write_text(
            "# W-1: Unconfigured\n\n## Outcome\n1. Works.\n\n## Invariants\n1. [INV-01] Holds.\n\n"
            "## Non-Goals\n1. None.\n\n## Verification\n- [INV-01] Verify.\n\n## Risk & Rollout\n- Declared Risk Tier: Tier 2\n",
            encoding="utf-8",
        )
        self._cli(root, "preview", "W-1", "--stage", "design", "--approve", "--approver", "human:devin")
        (root / "a.py").write_text("x = 1\n", encoding="utf-8")
        self._commit(root, "feat: add a")

        # Default config: stays backward-compatible ready_to_ship=True, but surfaces loud warnings
        b1 = self._cli(root, "bundle", "W-1")
        self.assertTrue(b1["ready_to_ship"])
        self.assertTrue(any("all unconfigured" in w for w in b1["warnings"]))
        md = self._cli(root, "ship", "W-1", "--dry-run")["body"]
        self.assertIn("### Warnings", md)

        # Turning on require_configured_for_tier2 blocks shipping when L1/L2 are skipped
        cfg_text = (root / ".featctl.toml").read_text(encoding="utf-8").replace(
            "require_configured_for_tier2 = false", "require_configured_for_tier2 = true"
        )
        (root / ".featctl.toml").write_text(cfg_text, encoding="utf-8")
        self._commit(root, "chore: enable strict tier2 verification gate")
        b2 = self._cli(root, "bundle", "W-1")
        self.assertFalse(b2["ready_to_ship"])
        self.assertTrue(any("require_configured_for_tier2" in bl for bl in b2["blockers"]))

    def test_fresh_remote_base_setup_hook_and_migration_collision_preflight(self) -> None:
        # Set up bare origin remote + primary clone + peer clone advancing origin/main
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
        # Include legacy duplicate 0012 migrations on main (must NOT cause false positives!)
        (repo / "migrations").mkdir()
        (repo / "migrations/0012_legacy_a.sql").write_text("SELECT 1;\n", encoding="utf-8")
        (repo / "migrations/0012_legacy_b.sql").write_text("SELECT 2;\n", encoding="utf-8")
        # Configure worktree.setup_command
        cfg = (repo / ".featctl.toml").read_text(encoding="utf-8").replace(
            'setup_command = ""', 'setup_command = "echo bootstrapped > .bootstrapped"'
        )
        (repo / ".featctl.toml").write_text(cfg, encoding="utf-8")
        (repo / ".gitignore").write_text(".featctl/\n.bootstrapped\n", encoding="utf-8")
        self._commit(repo, "init with legacy migrations")
        self._git(repo, "push", "-u", "origin", "main")

        # Peer pushes a new commit onto origin/main while repo's local main stays behind
        peer = base_tmp / "peer"
        self._git(base_tmp, "clone", str(bare), str(peer))
        self._git(peer, "config", "user.name", "Bob")
        self._git(peer, "config", "user.email", "bob@example.com")
        (peer / "upstream.txt").write_text("from origin main\n", encoding="utf-8")
        self._commit(peer, "feat: upstream change on main")
        self._git(peer, "push", "origin", "main")

        # featctl new --worktree fetches origin/main automatically and runs setup_command!
        created = self._cli(repo, "new", "MIG-1", "--tier", "2", "--worktree")
        wt = Path(created["worktree_path"])
        self.assertTrue(created["base_resolution"]["fetched"])
        self.assertEqual(created["base_resolution"]["resolved_base"], "origin/main")
        self.assertTrue((wt / "upstream.txt").is_file())
        self.assertEqual((wt / ".bootstrapped").read_text(encoding="utf-8").strip(), "bootstrapped")

        # Write outcome and add migration 0029 on feature branch
        fdir = wt / ".featctl/MIG-1"
        (fdir / "outcome.md").write_text(
            "# MIG-1: Template Column\n\n## Outcome\n1. Adds column.\n\n## Invariants\n1. [INV-01] Unique migration.\n\n"
            "## Non-Goals\n1. None.\n\n## Verification\n- [INV-01] Check migration.\n\n## Risk & Rollout\n- Declared Risk Tier: Tier 2\n",
            encoding="utf-8",
        )
        self._cli(wt, "preview", "MIG-1", "--stage", "design", "--approve", "--approver", "human:devin")
        (wt / "migrations/0029_source_template.sql").write_text("ALTER TABLE a ADD COLUMN s TEXT;\n", encoding="utf-8")
        self._commit(wt, "feat: add 0029_source_template")

        # Before peer adds a colliding 0029, legacy 0012 duplicates must NOT fail preflight!
        b_clean = self._cli(wt, "bundle", "MIG-1")
        self.assertEqual(b_clean["merge_preflight"]["status"], "pass")
        self.assertTrue(b_clean["ready_to_ship"], b_clean["blockers"])

        # Peer now merges 0029_stars.sql onto origin/main; after fetch, preflight catches the collision!
        (peer / "migrations/0029_stars.sql").write_text("CREATE TABLE stars (id TEXT);\n", encoding="utf-8")
        self._commit(peer, "feat: add 0029_stars on main")
        self._git(peer, "push", "origin", "main")
        self._git(wt, "fetch", "origin", "main")

        b_collide = self._cli(wt, "bundle", "MIG-1")
        self.assertEqual(b_collide["merge_preflight"]["status"], "fail")
        self.assertEqual(len(b_collide["merge_preflight"]["migration_collisions"]), 1)
        self.assertEqual(b_collide["merge_preflight"]["migration_collisions"][0]["prefix"], "0029")
        self.assertFalse(b_collide["ready_to_ship"])
        self.assertTrue(any("Duplicate migration sequence prefix" in bl for bl in b_collide["blockers"]))

        # Rename migration to 0030 -> clean again; then introduce a real file merge conflict on origin/main
        self._git(wt, "mv", "migrations/0029_source_template.sql", "migrations/0030_source_template.sql")
        (wt / "shared.txt").write_text("feature line\n", encoding="utf-8")
        self._commit(wt, "chore: bump migration to 0030 and edit shared.txt")
        (peer / "shared.txt").write_text("main conflicting line\n", encoding="utf-8")
        self._commit(peer, "feat: conflicting shared.txt on main")
        self._git(peer, "push", "origin", "main")
        self._git(wt, "fetch", "origin", "main")

        b_conflict = self._cli(wt, "bundle", "MIG-1")
        self.assertEqual(b_conflict["merge_preflight"]["status"], "fail")
        self.assertIn("shared.txt", b_conflict["merge_preflight"]["conflict_files"])
        self.assertFalse(b_conflict["ready_to_ship"])
        self.assertTrue(any("Merge conflict" in bl for bl in b_conflict["blockers"]))


if __name__ == "__main__":
    unittest.main()
