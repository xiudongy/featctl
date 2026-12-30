"""Comprehensive tests for Builder/Checker separation, isolated Checker runner, and ship gates."""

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
            "1. [INV-01] Unstarring an item on page 1 never skips an item on page 2.\n"
            "2. [INV-02] Revoked permissions never consume page quota.\n\n"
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
        # Builder writes an agent_summary in bundle first
        self.cli("bundle", "CHK-1", "--summary", "BUILDER_SECRET_RATIONALE_DO_NOT_LEAK")

        # Dirty worktree must be rejected by featctl check --pack
        scratch = self.root / "src/dirty.py"
        scratch.write_text("x = 1\n", encoding="utf-8")
        self.cli("check", "CHK-1", "--pack", error="Working tree is dirty")
        scratch.unlink()

        pack1 = self.cli("check", "CHK-1", "--pack")
        pack2 = self.cli("check", "CHK-1", "--pack")
        # Pack hash is deterministic for identical HEAD + approved inputs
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

    def test_independent_session_validation_rules(self) -> None:
        # Must build pack before recording verdict
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:codex",
            "--check",
            json.dumps({"case": "c1", "status": "pass"}),
            error="Missing checker-pack.json",
        )

        pack_sha = self.cli("check", "CHK-1", "--pack")["pack_sha256"]

        # Mismatched pack-sha rejected
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:codex",
            "--pack-sha",
            "0" * 64,
            "--check",
            json.dumps({"case": "c1", "status": "pass"}),
            error="pack SHA mismatch",
        )

        # Builder identity or builder:* prefix rejected
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "builder:Alice",
            "--check",
            json.dumps({"case": "c1", "status": "pass"}),
            error="distinct from Product Builder",
        )
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "builder:someone-else",
            "--check",
            json.dumps({"case": "c1", "status": "pass"}),
            error="builder:",
        )

        # request_changes requires at least one finding
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "request_changes",
            "--actor",
            "checker:codex",
            error="requires at least one structured finding",
        )

        # approve requires passing adversarial check
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:codex",
            error="at least one passing adversarial check",
        )

        # approve cannot proceed with open P0/P1 findings
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:codex",
            "--check",
            json.dumps({"case": "c1", "status": "pass"}),
            "--finding",
            json.dumps({"severity": "P1", "summary": "Offset skips item 25"}),
            error="open P0/P1",
        )

        # approve cannot proceed with a failed check
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:codex",
            "--check",
            json.dumps({"case": "c1", "status": "pass"}),
            "--check",
            json.dumps({"case": "c2", "status": "fail", "observed": "missed item 25"}),
            error="checker check(s) failed",
        )

        # Privacy scanner blocks secrets in checker summary/findings
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:codex",
            "--summary",
            "Found token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456",
            "--check",
            json.dumps({"case": "c1", "status": "pass"}),
            error="Privacy scanner blocked",
        )

        # Path traversal in checker check artifact is rejected
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:codex",
            "--pack-sha",
            pack_sha,
            "--check",
            json.dumps({"case": "c1", "status": "pass", "artifact": "artifacts/../outcome.md"}),
            error="unsafe local artifact",
        )

    def test_multi_round_request_changes_then_fix_then_approve(self) -> None:
        # Round 1: Checker finds a P1 bug and requests changes
        pack1 = self.cli("check", "CHK-1", "--pack")
        res1 = self.cli(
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
                    "repro": "Unstar item 1 of 26 then load page 2",
                }
            ),
        )
        self.assertEqual(res1["review"]["verdict"], "request_changes")

        # Bundle must be blocked while request_changes is active
        b1 = self.cli("bundle", "CHK-1")
        self.assertFalse(b1["ready_to_ship"])
        self.assertTrue(any("requested changes" in msg for msg in b1["blockers"]))

        # Builder commits a fix -> prior review is now stale AND still blocks
        (self.root / "src/stars.py").write_text("def page(offset, removed=0):\n    return max(0, offset - removed)\n", encoding="utf-8")
        self.commit("fix: decrement offset on unstar")

        b_stale = self.cli("bundle", "CHK-1")
        self.assertFalse(b_stale["ready_to_ship"])
        self.assertEqual(b_stale["checker_verdict"], "stale")
        self.assertTrue(any("requested changes and is now stale" in msg for msg in b_stale["blockers"]))

        # Trying to record against old pack-sha must fail
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:subagent-2",
            "--pack-sha",
            pack1["pack_sha256"],
            "--check",
            json.dumps({"case": "retest", "status": "pass"}),
            error="Stale checker-pack.json",
        )

        # Round 2: Fresh pack + Checker approves with non-blocking P3 note + local artifact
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
                    "findings": [
                        {
                            "severity": "P3",
                            "summary": "Consider documenting removed parameter",
                            "location": "src/stars.py:1",
                        }
                    ],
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
        self.assertEqual(res2["review"]["verdict"], "approve")
        self.assertEqual(len(res2["review"]["history"]), 1)
        self.assertEqual(res2["review"]["history"][0]["verdict"], "request_changes")

        b2 = self.cli("bundle", "CHK-1")
        self.assertTrue(b2["ready_to_ship"], b2["blockers"])
        self.assertEqual(b2["checker_verdict"], "approve")

        body = self.cli("ship", "CHK-1", "--dry-run")["body"]
        self.assertIn("### Independent Checker Review", body)
        self.assertIn("`approve` by `checker:subagent-2`", body)
        self.assertIn("Prior Rounds (1)", body)
        self.assertIn("unstar_then_load_more", body)
        self.assertIn("artifacts/probe.txt", body)
        self.assertIn("Consider documenting removed parameter", body)

        # Tampering the Checker-referenced artifact must block ship
        art.write_text("tampered\n", encoding="utf-8")
        self.cli("ship", "CHK-1", "--dry-run", error="Changed artifact: artifacts/probe.txt")

    def test_request_changes_and_protected_invariants_block_even_on_tier1(self) -> None:
        self.cli("new", "T1-ITEM", "--tier", "1", "--title", "Tier 1 Guard")
        # Tier 1 with no protected invariants and no checker -> ships cleanly
        self.assertTrue(self.cli("bundle", "T1-ITEM")["ready_to_ship"])

        # Checker issues request_changes on Tier 1 -> MUST block!
        pack = self.cli("check", "T1-ITEM", "--pack")
        self.cli(
            "check",
            "T1-ITEM",
            "--verdict",
            "request_changes",
            "--actor",
            "checker:auditor",
            "--pack-sha",
            pack["pack_sha256"],
            "--finding",
            json.dumps({"severity": "P1", "summary": "Tier 1 bug"}),
        )
        self.assertFalse(self.cli("bundle", "T1-ITEM")["ready_to_ship"])

        # Builder commits a fix WITHOUT re-checking -> stale previous request_changes STILL blocks Tier 1!
        (self.root / "src/t1.py").write_text("y = 2\n", encoding="utf-8")
        self.commit("fix: tier1 attempt")
        b = self.cli("bundle", "T1-ITEM")
        self.assertFalse(b["ready_to_ship"])
        self.assertTrue(any("requested changes and is now stale" in msg for msg in b["blockers"]))

        # Touching protected_invariant_paths also requires Checker approval on Tier 1
        self.cli("new", "T1-INV", "--tier", "1", "--title", "Protected Invariant Edit")
        (self.root / "tests/invariants").mkdir(parents=True)
        (self.root / "tests/invariants/test_core.py").write_text("assert True\n", encoding="utf-8")
        self.commit("test: touch protected invariant")
        b_inv = self.cli("bundle", "T1-INV")
        self.assertEqual(b_inv["risk_tier"], "tier_1")
        self.assertFalse(b_inv["ready_to_ship"])
        self.assertTrue(any("protected invariant changes require" in msg for msg in b_inv["blockers"]))

    def test_isolated_command_runner_uses_detached_worktree_and_cleans_up(self) -> None:
        # Command verifies it runs inside a detached worktree at HEAD with all FEATCTL_* env vars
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
        self.assertEqual(res["review"]["mode"], "isolated_command")
        self.assertEqual(res["review"]["actor"], "checker:isolated-bot")
        # Detached worktree must be cleanly removed
        self.assertEqual(self.git("worktree", "list"), before_worktrees)

        # Enforce require_isolated_command = true
        self.cfg.write_text(
            self.cfg.read_text(encoding="utf-8").replace(
                "require_isolated_command = false", "require_isolated_command = true"
            ),
            encoding="utf-8",
        )
        self.commit("chore: require isolated checker")
        # Re-run isolated checker on new commit
        self.cli("check", "CHK-1", "--command", checker_script)
        b_iso = self.cli("bundle", "CHK-1")
        self.assertTrue(b_iso["ready_to_ship"], b_iso["blockers"])

        # An independent_session review must be blocked when require_isolated_command = true
        pack = self.cli("check", "CHK-1", "--pack")
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:subagent",
            "--pack-sha",
            pack["pack_sha256"],
            "--check",
            json.dumps({"case": "manual_probe", "status": "pass"}),
        )
        b_manual = self.cli("bundle", "CHK-1")
        self.assertFalse(b_manual["ready_to_ship"])
        self.assertTrue(any("isolated_command mode" in msg for msg in b_manual["blockers"]))

    def test_isolated_command_rejects_tracked_edits_and_nonzero_approve_and_cleans_up(self) -> None:
        before_worktrees = self.git("worktree", "list")

        # Checker attempting to edit a tracked file must be rejected
        tamper_cmd = (
            'echo "# mutated" >> src/stars.py && '
            'echo \'{"verdict":"approve","actor":"checker:bad","checks_run":[{"case":"c","status":"pass"}]}\''
        )
        self.cli("check", "CHK-1", "--command", tamper_cmd, error="must remain read-only")
        self.assertEqual(self.git("worktree", "list"), before_worktrees)
        # Builder's working tree must remain untouched
        self.assertNotIn("# mutated", (self.root / "src/stars.py").read_text(encoding="utf-8"))

        # Non-zero exit code with verdict=approve must be rejected
        bad_exit_cmd = (
            'echo \'{"verdict":"approve","actor":"checker:bad","checks_run":[{"case":"c","status":"pass"}]}\' && exit 2'
        )
        self.cli("check", "CHK-1", "--command", bad_exit_cmd, error="exited non-zero")
        self.assertEqual(self.git("worktree", "list"), before_worktrees)

    def test_anti_tamper_at_ship_and_legacy_checker_approve_cannot_bypass(self) -> None:
        # Legacy bundle --checker-approve cannot satisfy Tier 2 Checker gates
        b_legacy = self.cli("bundle", "CHK-1", "--checker-approve", "--checker", "checker:legacy")
        self.assertFalse(b_legacy["ready_to_ship"])
        self.assertTrue(any("cannot satisfy Independent Checker gates" in msg for msg in b_legacy["blockers"]))

        # Even if someone hand-edits evidence-bundle.json to forge a valid approval, ship re-reads disk and blocks
        bundle_path = self.fdir / "evidence-bundle.json"
        tampered = json.loads(bundle_path.read_text(encoding="utf-8"))
        tampered["ready_to_ship"] = True
        tampered["blockers"] = []
        tampered["checker_review"] = {
            "verdict": "approve",
            "mode": "isolated_command",
            "actor": "checker:forged",
            "checks_run": [{"case": "forged", "status": "pass"}],
            "findings": [],
        }
        bundle_path.write_text(json.dumps(tampered), encoding="utf-8")
        self.cli("ship", "CHK-1", "--dry-run", error="Cannot ship CHK-1")

        # Tampering risk_tier to tier_1 inside evidence-bundle.json must also be blocked at ship
        tampered_tier = json.loads(bundle_path.read_text(encoding="utf-8"))
        tampered_tier["risk_tier"] = "tier_1"
        bundle_path.write_text(json.dumps(tampered_tier), encoding="utf-8")
        self.cli("ship", "CHK-1", "--dry-run", error="risk_tier mismatch")

        # Now run a legitimate check + bundle, then tamper checker-review.json on disk -> ship catches staleness
        (self.fdir / "checker-review.json").unlink()
        pack = self.cli("check", "CHK-1", "--pack")
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:real",
            "--pack-sha",
            pack["pack_sha256"],
            "--check",
            json.dumps({"case": "real_probe", "status": "pass"}),
        )
        self.assertTrue(self.cli("bundle", "CHK-1")["ready_to_ship"])

        # Tampering bundle['checker_review'] summary while keeping disk review intact must be blocked at ship
        tampered_md = json.loads(bundle_path.read_text(encoding="utf-8"))
        tampered_md["checker_review"]["summary"] = "forged PR markdown summary"
        bundle_path.write_text(json.dumps(tampered_md), encoding="utf-8")
        self.cli("ship", "CHK-1", "--dry-run", error="checker_review does not match")

        # Re-bundle cleanly, then delete checker-pack.json -> ship catches missing pack
        self.assertTrue(self.cli("bundle", "CHK-1")["ready_to_ship"])
        (self.fdir / "checker-pack.json").unlink()
        self.cli("ship", "CHK-1", "--dry-run", error="checker_pack_sha256")
        # Re-bundling after pack deletion marks review stale (pack_missing)
        b_missing_pack = self.cli("bundle", "CHK-1")
        self.assertFalse(b_missing_pack["ready_to_ship"])
        self.assertEqual(b_missing_pack["checker_verdict"], "stale")

        # Rebuild pack + re-approve + bundle, then tamper checker-review.json -> ship catches staleness
        pack = self.cli("check", "CHK-1", "--pack")
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:real",
            "--pack-sha",
            pack["pack_sha256"],
            "--check",
            json.dumps({"case": "real_probe", "status": "pass"}),
        )
        self.assertTrue(self.cli("bundle", "CHK-1")["ready_to_ship"])
        review_path = self.fdir / "checker-review.json"
        review_data = json.loads(review_path.read_text(encoding="utf-8"))
        review_data["summary"] = "tampered post-bundle"
        review_path.write_text(json.dumps(review_data), encoding="utf-8")
        self.cli("ship", "CHK-1", "--dry-run", error="checker_review_sha256")

    def test_checker_review_regressions_from_independent_audit(self) -> None:
        # 1) Legacy --checker-approve cannot override request_changes on Tier 1
        self.cli("new", "REG-T1", "--tier", "1", "--title", "Tier 1 Request Changes Guard")
        pack = self.cli("check", "REG-T1", "--pack")
        self.cli(
            "check",
            "REG-T1",
            "--verdict",
            "request_changes",
            "--actor",
            "checker:auditor",
            "--pack-sha",
            pack["pack_sha256"],
            "--finding",
            json.dumps({"severity": "P0", "summary": "Critical bug"}),
        )
        self.cli(
            "bundle",
            "REG-T1",
            "--checker-approve",
            "--checker",
            "checker:bypass",
            error="Cannot override an active or prior request_changes",
        )

        # 2) Tampering protected_invariants_touched in evidence-bundle.json blocked at ship
        self.cli("new", "REG-PROT", "--tier", "1", "--title", "Protected Tamper Guard")
        (self.root / "tests/invariants").mkdir(parents=True, exist_ok=True)
        (self.root / "tests/invariants/test_guard.py").write_text("assert True\n", encoding="utf-8")
        self.commit("test: add protected invariant")
        self.cli("bundle", "REG-PROT")
        prot_bundle = self.root / ".featctl/REG-PROT/evidence-bundle.json"
        data = json.loads(prot_bundle.read_text(encoding="utf-8"))
        data["verification"]["l4_ci_tamper_check"]["protected_invariants_touched"] = []
        prot_bundle.write_text(json.dumps(data), encoding="utf-8")
        self.cli("ship", "REG-PROT", "--dry-run", error="protected_invariants_touched mismatch")

        # 3) Relative symlink --result-file must be rejected
        pack2 = self.cli("check", "CHK-1", "--pack")
        real_res = self.fdir / "real-verdict.json"
        real_res.write_text(
            json.dumps(
                {
                    "verdict": "approve",
                    "actor": "checker:sym",
                    "checks_run": [{"case": "c1", "status": "pass"}],
                }
            ),
            encoding="utf-8",
        )
        sym_res = self.fdir / "sym-verdict.json"
        sym_res.symlink_to(real_res)
        self.cli(
            "check",
            "CHK-1",
            "--result-file",
            ".featctl/CHK-1/sym-verdict.json",
            "--pack-sha",
            pack2["pack_sha256"],
            error="Refusing to read symlinked state file",
        )

        # 4) Malformed --result-file with non-list findings or null actor/summary must fail cleanly
        bad_findings = self.fdir / "bad-findings.json"
        bad_findings.write_text(
            json.dumps(
                {
                    "verdict": "approve",
                    "actor": "checker:bad",
                    "checks_run": [{"case": "c1", "status": "pass"}],
                    "findings": {"severity": "P0", "summary": "Should not be dropped"},
                }
            ),
            encoding="utf-8",
        )
        self.cli(
            "check",
            "CHK-1",
            "--result-file",
            str(bad_findings),
            "--pack-sha",
            pack2["pack_sha256"],
            error="must be a list",
        )
        null_actor = self.fdir / "null-actor.json"
        null_actor.write_text(
            json.dumps(
                {
                    "verdict": "approve",
                    "actor": None,
                    "summary": None,
                    "checks_run": [{"case": "c1", "status": "pass"}],
                }
            ),
            encoding="utf-8",
        )
        self.cli(
            "check",
            "CHK-1",
            "--result-file",
            str(null_actor),
            "--pack-sha",
            pack2["pack_sha256"],
            error="must be a string",
        )

        # 5) Multi-line pretty-printed JSON on stdout (preceded by log lines) succeeds in isolated_command mode
        multiline_cmd = (
            'python3 -c \''
            'import json; print("running probe..."); '
            'print(json.dumps({"verdict": "approve", "actor": "checker:pretty", '
            '"summary": "ok", "checks_run": [{"case": "ml", "status": "pass"}]}, indent=2))'
            '\''
        )
        ml_res = self.cli("check", "CHK-1", "--command", multiline_cmd)
        self.assertEqual(ml_res["review"]["actor"], "checker:pretty")

        # 6) normalize_remote_ref strips refs/remotes/origin/ and remote_base_sha handles origin/ prefix
        self.assertEqual(normalize_remote_ref("refs/remotes/origin/main"), "main")
        self.assertEqual(normalize_remote_ref("origin/feat/v0.5"), "feat/v0.5")
        with tempfile.TemporaryDirectory() as mirror:
            self.git("clone", "--bare", ".", mirror)
            self.git("remote", "add", "origin", mirror)
            self.git("fetch", "origin")
            sha = GitHubAdapter(self.root).remote_base_sha("origin/main")
            self.assertEqual(len(sha), 40)

    def test_verify_remote_handles_origin_prefixed_base(self) -> None:
        self.cfg.write_text(
            self.cfg.read_text(encoding="utf-8").replace('provider = "local"', 'provider = "github"'),
            encoding="utf-8",
        )
        self.commit("chore: github forge")
        pack = self.cli("check", "CHK-1", "--pack")
        self.cli(
            "check",
            "CHK-1",
            "--verdict",
            "approve",
            "--actor",
            "checker:real",
            "--pack-sha",
            pack["pack_sha256"],
            "--check",
            json.dumps({"case": "real_probe", "status": "pass"}),
        )
        with tempfile.TemporaryDirectory() as mirror:
            self.git("clone", "--bare", ".", mirror)
            self.git("remote", "add", "origin", mirror)
            self.git("fetch", "origin")
            self.cli("bundle", "CHK-1", "--base", "origin/main")
            with patch("featctl.forge.GitHubAdapter.upsert_draft_pull_request", return_value={"action": "created"}) as pub:
                self.git("push", "origin", "feat/checker-demo")
                self.cli("ship", "CHK-1", "--base", "origin/main")
                pub.assert_called_once()

    def test_invalid_checker_config_rejected(self) -> None:
        self.cfg.write_text(
            self.cfg.read_text(encoding="utf-8").replace('require_on_tiers = ["tier_2", "tier_3"]', 'require_on_tiers = ["tier_9"]'),
            encoding="utf-8",
        )
        with self.assertRaisesRegex(Exception, "Unsupported tier 'tier_9'"):
            load_settings(self.root)


if __name__ == "__main__":
    unittest.main()
