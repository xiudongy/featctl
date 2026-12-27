"""Unit tests for .featctl.toml loading and risk-tier classification."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from featctl import FeatctlError
from featctl.config import RiskRulesConfig, classify_risk, glob_match, load_settings


class TestConfigAndRisk(unittest.TestCase):
    def test_default_settings_when_file_missing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            settings = load_settings(Path(tmp))
            self.assertEqual(settings.version, 2)
            self.assertEqual(settings.forge.auto_merge, "off")
            self.assertEqual(settings.forge.provider, "github")

    def test_rejects_auto_merge_enabled(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".featctl.toml").write_text(
                'version = 2\n[forge]\nprovider = "github"\nauto_merge = "on"\n',
                encoding="utf-8",
            )
            with self.assertRaises(FeatctlError) as ctx:
                load_settings(root)
            self.assertIn("auto_merge", str(ctx.exception))

    def test_rejects_unsupported_version_and_forge(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".featctl.toml").write_text("version = 1\n", encoding="utf-8")
            with self.assertRaises(FeatctlError):
                load_settings(root)

            (root / ".featctl.toml").write_text(
                'version = 2\n[forge]\nprovider = "bitbucket"\n', encoding="utf-8"
            )
            with self.assertRaises(FeatctlError):
                load_settings(root)

    def test_rejects_symlinked_config(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            real = root / "real.toml"
            real.write_text("version = 2\n", encoding="utf-8")
            (root / ".featctl.toml").symlink_to(real)
            with self.assertRaises(FeatctlError):
                load_settings(root)

    def test_glob_match_recursive_patterns(self) -> None:
        self.assertTrue(glob_match("src/ledger/post.py", "src/ledger/**"))
        self.assertTrue(glob_match("src/ledger/nested/entry.py", "src/ledger/**"))
        self.assertFalse(glob_match("src/ui/button.tsx", "src/ledger/**"))
        self.assertTrue(glob_match("migrations/0042_webhooks.sql", "migrations/**"))
        self.assertTrue(glob_match("tests/invariants/test_idempotency.py", "tests/invariants/**"))

    def test_classify_risk_anti_downgrade_and_escalation(self) -> None:
        rules = RiskRulesConfig()

        # Tier 1 default for ordinary UI/feature files
        tier, _ = classify_risk(["src/ui/banner.tsx"], rules, declared_tier="tier_1")
        self.assertEqual(tier, "tier_1")

        # Anti-downgrade: touching migrations elevates tier_1 -> tier_2
        tier, reasons = classify_risk(["migrations/001_init.sql"], rules, declared_tier="tier_1")
        self.assertEqual(tier, "tier_2")
        self.assertTrue(any("Anti-downgrade" in r for r in reasons))

        # Anti-downgrade: touching ledger elevates tier_2 -> tier_3
        tier, reasons = classify_risk(["src/ledger/balance.py"], rules, declared_tier="tier_2")
        self.assertEqual(tier, "tier_3")
        self.assertTrue(any("tier_3" in r for r in reasons))

        # Human can always escalate upward
        tier, reasons = classify_risk(["src/ui/banner.tsx"], rules, declared_tier="tier_3")
        self.assertEqual(tier, "tier_3")
        self.assertTrue(any("Escalated" in r for r in reasons))


if __name__ == "__main__":
    unittest.main()
