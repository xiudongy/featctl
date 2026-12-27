"""Unit tests for one-page outcome.md parsing and scaffolding."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from featctl import FeatctlError
from featctl.outcome import parse_outcome, scaffold_outcome


class TestOutcome(unittest.TestCase):
    def test_scaffold_and_parse_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "outcome.md"
            scaffold_outcome(path, "FEAT-104", title="Webhook Retries")
            doc = parse_outcome(path)
            self.assertEqual(doc.feature_id, "FEAT-104")
            self.assertEqual(doc.title, "Webhook Retries")
            self.assertEqual(doc.declared_tier, "tier_1")
            self.assertEqual(doc.feature_flag, "feat_104_enabled")
            self.assertGreaterEqual(len(doc.outcomes), 1)
            self.assertGreaterEqual(len(doc.invariants), 1)

    def test_parse_bilingual_headings_and_tier2(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "outcome.md"
            path.write_text(
                "# FEAT-202: 出站幂等重试\n\n"
                "- **Risk Tier**: Tier 2（数据库迁移）\n"
                "- **Rollout**: Feature Flag `retry_v2`（默认关闭）\n\n"
                "## Outcome（业务结果）\n"
                "1. 临时 5xx 自动重试。\n\n"
                "## Invariants（红线）\n"
                "1. 相同 delivery_id 最多投递一次。\n\n"
                "## Non-Goals（不做）\n"
                "- 不改同步通知。\n",
                encoding="utf-8",
            )
            doc = parse_outcome(path)
            self.assertEqual(doc.declared_tier, "tier_2")
            self.assertEqual(doc.feature_flag, "retry_v2")
            self.assertEqual(doc.non_goals, ("不改同步通知。",))

    def test_rejects_missing_invariants_or_symlink(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bad = root / "bad.md"
            bad.write_text("# FEAT-1: Bad\n\n## Outcome\n1. Something\n", encoding="utf-8")
            with self.assertRaises(FeatctlError):
                parse_outcome(bad)

            good = root / "good.md"
            scaffold_outcome(good, "FEAT-2")
            link = root / "link.md"
            link.symlink_to(good)
            with self.assertRaises(FeatctlError):
                parse_outcome(link)


if __name__ == "__main__":
    unittest.main()
