"""Verification-first delivery, exercised against real Git repositories."""

import contextlib
import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from featctl.cli import main


class TestDelivery(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.git("init", "-b", "main")
        self.git("config", "user.name", "Tester")
        self.git("config", "user.email", "test@example.com")
        self.cli("init", "--forge", "local")
        self.cfg = self.root / ".featctl.toml"
        self.commit()
        self.git("checkout", "-b", "feature")
        self.cli("new", "DEMO")
        self.fdir = self.root / ".featctl/DEMO"
        self.plan = self.fdir / "outcome.md"
        self.bundle = self.fdir / "evidence-bundle.json"

    def git(self, *args):
        return subprocess.run(
            ["git", *args], cwd=self.root, check=True, capture_output=True, text=True
        ).stdout.strip()

    def commit(self):
        self.git("add", ".")
        self.git("commit", "-m", "fixture")

    def cli(self, *args, error=""):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.chdir(self.root), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = main(list(args))
        self.assertEqual(code, 1 if error else 0, err.getvalue())
        if error:
            self.assertIn(error, err.getvalue())
            return {}
        return json.loads(out.getvalue())

    def test_markdown_design_and_implementation_have_separate_lifetimes(self):
        self.assertIn("## Verification", self.plan.read_text())
        self.plan.write_text(self.plan.read_text() + "- [INV-01] Replay and count accepted events.\n")
        self.cli("preview", "DEMO", "--stage", "design")
        self.cli("preview", "DEMO", "--stage", "live", "--approve")
        self.assertFalse(self.cli("bundle", "DEMO")["ready_to_ship"])
        self.cli("preview", "DEMO", "--stage", "design", "--approve")
        (self.root / "worker.py").write_text("pass\n")
        self.commit()
        data = self.cli("bundle", "DEMO", "--summary", "Reload pending CI")
        self.assertTrue(data["ready_to_ship"])
        self.assertEqual(data["visual_evidence"]["status"], "not_required")
        body = self.cli("ship", "DEMO", "--dry-run")["body"]
        self.assertIn("count accepted events", body)
        self.assertIn("Reload pending CI", body)
        self.assertNotIn("design-mock.html", body)
        self.plan.write_text(self.plan.read_text().replace("accepted", "attempted"))
        self.cli("ship", "DEMO", error="outcome")
        self.assertFalse(self.cli("bundle", "DEMO")["ready_to_ship"])
        state = self.cli("preview", "DEMO", "--stage", "design", "--approve")
        self.assertEqual(state["preview"]["design"]["approved_revision"], 2)
        self.assertTrue(self.cli("bundle", "DEMO")["ready_to_ship"])

    def test_removed_custom_mock_and_stale_visual(self):
        mock = self.fdir / "custom.html"
        mock.write_text("<p>preview</p>")
        self.cli("preview", "DEMO", "--mock", str(mock))
        self.cli("preview", "DEMO", "--stage", "design", "--approve")
        image = self.fdir / "artifacts/shot.png"
        image.parent.mkdir()
        image.touch()
        self.assertFalse(self.cli("bundle", "DEMO")["ready_to_ship"])
        image.write_bytes(b"test image")
        self.assertTrue(self.cli("bundle", "DEMO")["ready_to_ship"])
        image.write_bytes(b"other")
        self.cli("ship", "DEMO", error="shot.png")
        image.unlink()
        self.cli("ship", "DEMO", error="shot.png")
        image.write_bytes(b"test image")
        mock.unlink()
        self.cli("ship", "DEMO", error="mock")
        self.assertFalse(self.cli("bundle", "DEMO")["ready_to_ship"])

    def test_dirty_before_or_after_tests_cannot_certify_head(self):
        scratch = self.root / "temporary.py"
        scratch.touch()
        self.assertFalse(self.cli("bundle", "DEMO", "--committed-only")["ready_to_ship"])
        scratch.unlink()
        self.cli("ship", "DEMO", error="worktree")
        self.assertTrue(self.cli("bundle", "DEMO")["ready_to_ship"])
        scratch.touch()
        self.git("add", ".")
        self.cli("ship", "DEMO", error="worktree")
        self.cfg.write_text(
            self.cfg.read_text().replace('l1_command = ""', 'l1_command = "touch generated.py"')
        )
        self.commit()
        self.assertFalse(self.cli("bundle", "DEMO")["ready_to_ship"])

    def test_base_ref_and_preview_changes(self):
        self.git("branch", "other")
        self.cli("bundle", "DEMO")
        self.cli("ship", "DEMO", "--base", "other", error="base_ref")
        self.cli("preview", "DEMO", "--stage", "design")
        self.cli("ship", "DEMO", error="preview")

    def test_runner_cases_and_referenced_artifact(self):
        report = self.fdir / "artifacts/retry.json"
        report.parent.mkdir()
        report.write_text("{}")
        (self.root / "results.json").write_text(
            json.dumps(
                {
                    "checks": [
                        {
                            "inv": "INV-01",
                            "case": "replay",
                            "status": "pass",
                            "observed": "accepted=1",
                            "artifact": "artifacts/retry.json",
                        },
                        {"inv": "INV-01", "case": "cancel", "status": "xfail"},
                        {"inv": "INV-01", "case": "reload", "status": "skip"},
                    ]
                }
            )
        )
        self.cfg.write_text(
            self.cfg.read_text().replace('l2_command = ""', 'l2_command = "cat results.json"')
        )
        self.commit()
        self.cli("bundle", "DEMO")
        body = self.cli("ship", "DEMO", "--dry-run")["body"]
        for value in ("replay", "accepted=1", "xfail", "reload", "artifacts/retry.json"):
            self.assertIn(value, body)
        report.unlink()
        self.cli("ship", "DEMO", error="retry.json")

    def test_runner_cannot_override_status_or_hide_failure(self):
        (self.root / "results.json").write_text('{"status":"pass","exit_code":0,"scoped":false}')
        self.cfg.write_text(
            self.cfg.read_text().replace('l2_command = ""', 'l2_command = "cat results.json && exit 2"')
        )
        self.commit()
        self.assertFalse(self.cli("bundle", "DEMO")["ready_to_ship"])
        layer = json.loads(self.bundle.read_text())["verification"]["l2_invariants_property_tests"]
        self.assertEqual((layer["status"], layer["exit_code"]), ("fail", 2))

    def test_remote_head_and_privacy(self):
        self.cfg.write_text(self.cfg.read_text().replace('provider = "local"', 'provider = "github"'))
        self.commit()
        with tempfile.TemporaryDirectory() as mirror:
            self.git("clone", "--bare", ".", mirror)
            self.git("remote", "add", "origin", mirror)
            self.cli("bundle", "DEMO", "--summary", "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456")
            self.cli("ship", "DEMO", "--dry-run", error="Privacy")
            (self.root / "app.py").touch()
            self.commit()
            self.cli("bundle", "DEMO")
            with patch("featctl.forge.GitHubAdapter.upsert_draft_pull_request", return_value={}) as publish:
                self.cli("ship", "DEMO", error="origin/feature")
                publish.assert_not_called()
                self.git("push", "origin", "feature")
                self.cli("ship", "DEMO")
                publish.assert_called_once()

    def test_legacy_approval_survives_upgrade_but_old_bundle_does_not(self):
        self.plan.write_text(self.plan.read_text().replace("Tier 1", "Tier 2"))
        (self.fdir / "preview.json").write_text('{"human_approved_at":"2026-01-01"}')
        self.bundle.write_text('{"schema_version":4,"ready_to_ship":true}')
        self.cli("ship", "DEMO", error="Re-run")
        pack_sha = self.cli("check", "DEMO", "--pack")["pack_sha256"]
        self.cli(
            "check",
            "DEMO",
            "--verdict",
            "approve",
            "--actor",
            "checker:independent",
            "--pack-sha",
            pack_sha,
            "--check",
            json.dumps({"inv": "INV-01", "case": "upgrade_smoke", "status": "pass", "observed": "ok"}),
        )
        self.assertTrue(self.cli("bundle", "DEMO")["ready_to_ship"])
        self.assertIn("Legacy approval", self.cli("ship", "DEMO", "--dry-run")["body"])
        self.cli("preview", "DEMO", "--stage", "design", "--approve")
        self.assertTrue(self.cli("bundle", "DEMO")["ready_to_ship"])
        self.assertNotIn("Legacy approval", self.cli("ship", "DEMO", "--dry-run")["body"])

    def test_advancing_base_only_invalidates_changed_merge_base(self):
        (self.root / "app.py").touch()
        self.commit()
        self.cli("bundle", "DEMO")
        self.git("checkout", "main")
        (self.root / "unrelated").touch()
        self.commit()
        self.git("checkout", "feature")
        self.cli("ship", "DEMO", "--dry-run")
        self.git("branch", "-f", "main", "feature")
        self.cli("ship", "DEMO", "--dry-run", error="merge_base")

    def test_report_conflict_and_invalid_cases(self):
        (self.root / "results.json").write_text(
            json.dumps(
                {
                    "checks": [
                        {"inv": "INV-01", "case": "bad", "status": "fail"},
                        {"inv": "INV-01", "case": "typo", "status": "PASSED?"},
                        {"status": "pass"},
                    ]
                }
            )
        )
        self.cfg.write_text(
            self.cfg.read_text().replace('l1_command = ""', 'l1_command = "cat results.json"')
        )
        self.commit()
        self.assertFalse(self.cli("bundle", "DEMO")["ready_to_ship"])
        saved = json.loads(self.bundle.read_text())
        layer = saved["verification"]["l1_static_and_contracts"]
        self.assertEqual(layer["exit_code"], 0)
        self.assertEqual([c["status"] for c in layer["checks"]], ["fail", "unknown", "unknown"])
        saved["ready_to_ship"] = True
        self.bundle.write_text(json.dumps(saved))
        self.cli("ship", "DEMO", error="Verification layer failed")

    def test_case_artifacts_cannot_escape_feature(self):
        folder = self.fdir / "artifacts"
        folder.mkdir()
        (folder / "link").symlink_to(self.plan)
        (folder / "dir").symlink_to(self.fdir, target_is_directory=True)
        self.cfg.write_text(
            self.cfg.read_text().replace('l1_command = ""', 'l1_command = "cat results.json"')
        )
        for ref in ("artifacts/../outcome.md", "artifacts/link", "artifacts/dir/outcome.md", str(self.plan)):
            with self.subTest(ref=ref):
                check = {"inv": "INV-01", "case": "replay", "status": "pass", "artifact": ref}
                (self.root / "results.json").write_text(json.dumps({"checks": [check]}))
                self.cli("bundle", "DEMO", error="unsafe local artifact")
