"""Unit tests for four-layer verification, mutation gate, privacy scanner, and Decision View."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from featctl.bundle import build_evidence_bundle, render_decision_markdown
from featctl.config import Settings, VerificationConfig
from featctl.outcome import OutcomeDoc
from featctl.verify import run_verification_funnel, scan_privacy


class TestVerifyAndBundle(unittest.TestCase):
    def test_mutation_kill_rate_gate_enforced_on_tier2(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg = VerificationConfig(
                l1_command="echo '{\"checks\": 12}'",
                l2_command="echo '{\"cases\": 200}'",
                l3_e2e_command="echo '{\"mutation_kill_rate\": 0.65}'",
                mutation_min_kill_rate=0.80,
            )
            result = run_verification_funnel(
                root=root,
                cfg=cfg,
                changed_files=["migrations/001.sql"],
                risk_tier="tier_2",
                builder_actor="builder:alice",
                checker_actor="checker:bob",
            )
            self.assertEqual(result["l1_static_and_contracts"]["status"], "pass")
            self.assertEqual(result["l2_invariants_property_tests"]["status"], "pass")
            self.assertEqual(result["l3_e2e_and_mutation"]["status"], "fail")
            self.assertIn("mutation_gate_error", result["l3_e2e_and_mutation"])

    def test_l4_tamper_check_audits_builder_modifying_invariants(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg = VerificationConfig()
            # Without independent checker -> transparent warn (not an artificial blocker)
            res_warn = run_verification_funnel(
                root=root,
                cfg=cfg,
                changed_files=["tests/invariants/test_ledger.py"],
                risk_tier="tier_2",
                builder_actor="builder:alice",
                checker_actor="",
            )
            self.assertEqual(res_warn["l4_ci_tamper_check"]["status"], "warn")
            self.assertEqual(
                res_warn["l4_ci_tamper_check"]["protected_invariants_touched"],
                ["tests/invariants/test_ledger.py"],
            )

            # Same actor as builder -> still warn
            res_self = run_verification_funnel(
                root=root,
                cfg=cfg,
                changed_files=["tests/invariants/test_ledger.py"],
                risk_tier="tier_2",
                builder_actor="builder:alice",
                checker_actor="builder:alice",
            )
            self.assertEqual(res_self["l4_ci_tamper_check"]["status"], "warn")

            # Distinct checker -> pass
            res_ok = run_verification_funnel(
                root=root,
                cfg=cfg,
                changed_files=["tests/invariants/test_ledger.py"],
                risk_tier="tier_2",
                builder_actor="builder:alice",
                checker_actor="checker:bob",
            )
            self.assertEqual(res_ok["l4_ci_tamper_check"]["status"], "pass")

    def test_privacy_scanner_detects_tokens_and_dotenv_without_exposing_plaintext(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            secret_val = "super_secret_db_pass_98765"
            (root / ".env").write_text(f"DB_PASSWORD={secret_val}\n", encoding="utf-8")

            text = (
                "Leak 1: ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456\n"
                f"Leak 2: {secret_val}\n"
                "Leak 3: AKIAIOSFODNN7EXAMPLE\n"
            )
            hits = scan_privacy(text, root=root)
            self.assertEqual(hits, ["aws_access_key", "dotenv_secret", "github_token"])
            for h in hits:
                self.assertNotIn(secret_val, h)

    def test_decision_markdown_contains_key_sections(self) -> None:
        outcome = OutcomeDoc(
            feature_id="FEAT-99",
            title="Idempotent Webhooks",
            declared_tier="tier_2",
            rollout_line="Feature Flag `wh_retry`",
            feature_flag="wh_retry",
            outcomes=("Retries 5xx automatically",),
            invariants=("At-most-once delivery per delivery_id",),
            non_goals=("No admin UI",),
        )
        verification = {
            "l1_static_and_contracts": {"status": "pass", "duration_ms": 120},
            "l2_invariants_property_tests": {"status": "pass", "duration_ms": 250},
            "l3_e2e_and_mutation": {"status": "pass", "mutation_kill_rate": 0.92},
            "l4_ci_tamper_check": {"status": "pass", "distinct_checker_actor": True},
        }
        bundle = build_evidence_bundle(
            outcome=outcome,
            commit_sha="a" * 40,
            base_sha="b" * 40,
            risk_tier="tier_2",
            risk_reasons=["Touches tier_2 paths: migrations/001.sql"],
            preview_state={
                "url": "https://preview-feat-99.local",
                "human_approved_at": "2026-12-27T12:00:00Z",
                "approved_by": "human:devin",
            },
            changed_files=["migrations/001.sql", "src/webhooks/worker.py"],
            verification=verification,
            checker_review={
                "actor": "checker:independent",
                "mode": "independent_session",
                "verdict": "approve",
                "commit_sha": "a" * 40,
                "summary": "Verified idempotency under duplicate delivery.",
                "checks_run": [
                    {
                        "inv": "INV-01",
                        "case": "duplicate_delivery",
                        "status": "pass",
                        "observed": "1 persisted delivery",
                    }
                ],
                "findings": [],
            },
            builder_actor="builder:devin",
            settings=Settings(),
        )
        self.assertTrue(bundle["ready_to_ship"])
        md = render_decision_markdown(bundle, "c" * 64)
        self.assertIn("## FEAT-99: Idempotent Webhooks", md)
        self.assertIn("`tier_2`", md)
        self.assertIn("mutation_kill_rate=0.92", md)
        self.assertIn("### Independent Checker Review", md)
        self.assertIn("duplicate_delivery", md)
        self.assertIn("flags set wh_retry off", md)


if __name__ == "__main__":
    unittest.main()
