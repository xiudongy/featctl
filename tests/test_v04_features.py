"""Tests for featctl v0.4.0 features (Design-Mock Grill Loop, Visual Evidence, Single Human Gate)."""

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


class TestV04Features(unittest.TestCase):
    def _init_repo(self, root: Path) -> None:
        _git(root, "init", "-b", "main")
        _git(root, "config", "user.name", "Alice")
        _git(root, "config", "user.email", "alice@example.com")
        (root / "README.md").write_text("# Demo\n", encoding="utf-8")
        _git(root, "add", "README.md")
        _git(root, "commit", "-m", "init")

    def test_design_mock_grill_loop_visual_evidence_and_single_approval(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._init_repo(root)
            code, out, err = _run_cli(root, ["init", "--runtime", "claude", "--forge", "local"])
            self.assertEqual(code, 0, err)
            self.assertTrue((root / ".claude/commands/featctl/roles/designer.md").exists())

            _git(root, "add", ".")
            _git(root, "commit", "-m", "configure featctl")
            _git(root, "checkout", "-b", "feat/ui-redesign")
            _run_cli(root, ["new", "FEAT-UI", "--tier", "2", "--title", "UI Redesign"])

            mock_path = root / ".featctl/FEAT-UI/design-mock.html"
            mock_path.write_text("<html><body><h1>v1</h1></body></html>", encoding="utf-8")

            # Round 1 snapshot
            code, out, err = _run_cli(
                root,
                ["preview", "FEAT-UI", "--stage", "design", "--note", "v1: initial two-pane layout"],
            )
            self.assertEqual(code, 0, err)
            design = json.loads(out)["preview"]["design"]
            self.assertEqual(design["revision"], 1)
            self.assertEqual(len(design["decisions"]), 1)

            # Round 2 iteration updates mock HTML -> revision increments to 2
            mock_path.write_text("<html><body><h1>v2 drawer</h1></body></html>", encoding="utf-8")
            code, out, err = _run_cli(
                root,
                ["preview", "FEAT-UI", "--stage", "design", "--note", "v2: replaced modal with right drawer"],
            )
            self.assertEqual(code, 0, err)
            design = json.loads(out)["preview"]["design"]
            self.assertEqual(design["revision"], 2)
            self.assertEqual(len(design["decisions"]), 2)

            # Bundle before approval and before visual evidence -> blocked on both
            code, out, err = _run_cli(root, ["bundle", "FEAT-UI"])
            self.assertEqual(code, 0, err)
            b = json.loads(out)
            self.assertFalse(b["ready_to_ship"])
            self.assertEqual(b["visual_evidence"]["status"], "missing")
            self.assertTrue(any("Design Alignment approval" in msg for msg in b["blockers"]))
            self.assertTrue(any("screenshot or video" in msg for msg in b["blockers"]))

            # Human approves in natural language -> Agent locks design approval
            code, out, err = _run_cli(
                root,
                ["preview", "FEAT-UI", "--stage", "design", "--approve", "--approver", "human:devin"],
            )
            self.assertEqual(code, 0, err)
            self.assertEqual(json.loads(out)["preview"]["design"]["approved_revision"], 2)

            # Implement UI code + capture screenshot & video into .featctl/FEAT-UI/artifacts/
            (root / "src").mkdir()
            (root / "src/page.css").write_text(".drawer { width: 420px; }\n", encoding="utf-8")
            _git(root, "add", "src/page.css")
            _git(root, "commit", "-m", "feat: implement drawer layout")

            art_dir = root / ".featctl/FEAT-UI/artifacts"
            art_dir.mkdir(parents=True, exist_ok=True)
            (art_dir / "01-desktop.png").write_bytes(b"\x89PNG\r\n\x1a\nfake-png")
            (art_dir / "02-flow.webm").write_bytes(b"\x1aE\xdf\xa3fake-webm")

            # Tier 2 requires Independent Checker approval (no second human signature needed)
            code, pack_out, err = _run_cli(root, ["check", "FEAT-UI", "--pack"])
            self.assertEqual(code, 0, err)
            pack_sha = json.loads(pack_out)["pack_sha256"]
            code, _, err = _run_cli(
                root,
                [
                    "check",
                    "FEAT-UI",
                    "--verdict",
                    "approve",
                    "--actor",
                    "checker:independent",
                    "--pack-sha",
                    pack_sha,
                    "--check",
                    json.dumps({"inv": "INV-01", "case": "drawer_layout_check", "status": "pass", "observed": "420px drawer verified"}),
                ],
            )
            self.assertEqual(code, 0, err)

            # Bundle passes with Design Approval + visual evidence + Independent Checker approval
            code, out, err = _run_cli(root, ["bundle", "FEAT-UI"])
            self.assertEqual(code, 0, err)
            b = json.loads(out)
            self.assertTrue(b["ready_to_ship"], b["blockers"])
            self.assertEqual(b["visual_evidence"]["status"], "pass")
            self.assertEqual(b["visual_evidence"]["screenshots"], 1)
            self.assertEqual(b["visual_evidence"]["videos"], 1)

            # Ship dry-run renders Design Alignment, Design Decisions, Visual Evidence, and Checker Review
            code, out, err = _run_cli(root, ["ship", "FEAT-UI", "--dry-run"])
            self.assertEqual(code, 0, err)
            body = json.loads(out)["body"]
            self.assertIn("Design Alignment", body)
            self.assertIn("v2: replaced modal with right drawer", body)
            self.assertIn("Visual Evidence", body)
            self.assertIn("Independent Checker Review", body)
            self.assertIn("artifacts/01-desktop.png", body)
            self.assertIn("artifacts/02-flow.webm", body)

            # Changing the approved design invalidates that approval.
            mock_path.write_text("<html><body><h1>v3 tweaked</h1></body></html>", encoding="utf-8")
            code, out, err = _run_cli(root, ["bundle", "FEAT-UI"])
            self.assertEqual(code, 0, err)
            self.assertFalse(json.loads(out)["ready_to_ship"])
            saved = json.loads((root / ".featctl/FEAT-UI/evidence-bundle.json").read_text(encoding="utf-8"))
            self.assertTrue(saved["preview"]["design"]["design_drift"])

    def test_ui_file_changes_require_visual_evidence_unless_disabled(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self._init_repo(root)
            _run_cli(root, ["init", "--forge", "local"])
            _git(root, "add", ".")
            _git(root, "commit", "-m", "configure featctl")
            _git(root, "checkout", "-b", "feat/css-tweak")
            _run_cli(root, ["new", "FEAT-CSS", "--tier", "1", "--title", "CSS Tweak"])

            (root / "styles").mkdir()
            (root / "styles/app.css").write_text("body { color: #111; }\n", encoding="utf-8")
            _git(root, "add", "styles/app.css")
            _git(root, "commit", "-m", "style: tweak body color")

            # Tier 1 UI change: no design approval required, but visual evidence IS required
            code, out, err = _run_cli(root, ["bundle", "FEAT-CSS"])
            self.assertEqual(code, 0, err)
            b = json.loads(out)
            self.assertFalse(b["ready_to_ship"])
            self.assertEqual(b["visual_evidence"]["status"], "missing")
            self.assertEqual(len(b["blockers"]), 1)

            # Adding a screenshot resolves it immediately
            art_dir = root / ".featctl/FEAT-CSS/artifacts"
            art_dir.mkdir(parents=True, exist_ok=True)
            (art_dir / "after.png").write_bytes(b"\x89PNG\r\n\x1a\n")
            code, out, err = _run_cli(root, ["bundle", "FEAT-CSS"])
            self.assertEqual(code, 0, err)
            self.assertTrue(json.loads(out)["ready_to_ship"])

            # Removing screenshot + setting require_visual_evidence = "off" allows shipping
            (art_dir / "after.png").unlink()
            cfg = (root / ".featctl.toml").read_text(encoding="utf-8").replace(
                'require_visual_evidence = "auto"', 'require_visual_evidence = "off"'
            )
            (root / ".featctl.toml").write_text(cfg, encoding="utf-8")
            _git(root, "commit", "-am", "disable visual evidence")
            code, out, err = _run_cli(root, ["bundle", "FEAT-CSS"])
            self.assertEqual(code, 0, err)
            self.assertTrue(json.loads(out)["ready_to_ship"])
            self.assertEqual(json.loads(out)["visual_evidence"]["status"], "not_required")


if __name__ == "__main__":
    unittest.main()
