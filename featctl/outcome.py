"""One-page outcome.md parser, validator, and scaffold generator."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from featctl import FeatctlError
from featctl.config import RiskTier

OUTCOME_TEMPLATE = """\
# {feature_id}: {title}

- **Risk Tier**: Tier 1
- **Rollout**: Feature Flag `{flag}` (default off)

## Outcome
1. Describe the observable user or system outcome to achieve.

## Invariants
1. State a non-negotiable business rule or backward-compatibility invariant.

## Non-Goals
- Explicitly list what this feature will not change.
"""

_TIER_RE = re.compile(r"tier\s*[_\-\s]?(1|2|3)", re.IGNORECASE)
_HEADING_RE = re.compile(r"^##\s+(.+?)\s*$")
_ITEM_RE = re.compile(r"^\s*(?:[-*]|\d+\.)\s+(.+?)\s*$")
_FLAG_RE = re.compile(r"`([a-zA-Z0-9_.\-]+)`")


@dataclass(frozen=True)
class OutcomeDoc:
    feature_id: str
    title: str
    declared_tier: RiskTier
    rollout_line: str
    feature_flag: str
    outcomes: tuple[str, ...]
    invariants: tuple[str, ...]
    non_goals: tuple[str, ...]


def _normalize_section(heading: str) -> str:
    lower = heading.lower()
    if lower.startswith("outcome"):
        return "outcome"
    if lower.startswith("invariant"):
        return "invariants"
    if lower.startswith("non-goal") or lower.startswith("non goal"):
        return "non_goals"
    return ""


def parse_outcome(path: Path, expected_id: str | None = None) -> OutcomeDoc:
    """Parse and validate a one-page outcome.md document."""
    if not path.exists():
        raise FeatctlError(f"Missing outcome document: {path}")
    if path.is_symlink():
        raise FeatctlError(f"Outcome document must not be a symlink: {path}")

    lines = path.read_text(encoding="utf-8").splitlines()
    title_line = ""
    declared_tier: RiskTier = "tier_1"
    rollout_line = ""
    sections: dict[str, list[str]] = {"outcome": [], "invariants": [], "non_goals": []}
    current_section = ""

    for line in lines:
        stripped = line.strip()
        if not title_line and stripped.startswith("# "):
            title_line = stripped[2:].strip()
            continue

        sec_match = _HEADING_RE.match(stripped)
        if sec_match:
            current_section = _normalize_section(sec_match.group(1))
            continue

        if not current_section:
            if "risk tier" in stripped.lower():
                m = _TIER_RE.search(stripped)
                if m:
                    declared_tier = f"tier_{m.group(1)}"  # type: ignore[assignment]
            elif "rollout" in stripped.lower():
                rollout_line = stripped.split(":", 1)[-1].strip()
            continue

        item_match = _ITEM_RE.match(line)
        if item_match and current_section in sections:
            sections[current_section].append(item_match.group(1).strip())

    if not title_line:
        raise FeatctlError(f"Outcome document must start with a '# <ID>: <Title>' heading: {path}")

    if ":" in title_line:
        fid, title = [part.strip() for part in title_line.split(":", 1)]
    else:
        fid = expected_id or "FEAT"
        title = title_line

    if not sections["outcome"]:
        raise FeatctlError("outcome.md must contain at least one item under '## Outcome'.")
    if not sections["invariants"]:
        raise FeatctlError("outcome.md must contain at least one item under '## Invariants'.")

    flag_match = _FLAG_RE.search(rollout_line)
    feature_flag = flag_match.group(1) if flag_match else ""

    return OutcomeDoc(
        feature_id=fid,
        title=title,
        declared_tier=declared_tier,
        rollout_line=rollout_line,
        feature_flag=feature_flag,
        outcomes=tuple(sections["outcome"]),
        invariants=tuple(sections["invariants"]),
        non_goals=tuple(sections["non_goals"]),
    )


def scaffold_outcome(path: Path, feature_id: str, title: str = "New Feature") -> Path:
    """Create a starter one-page outcome.md if it does not already exist."""
    if path.exists():
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    slug = re.sub(r"[^a-zA-Z0-9]+", "_", feature_id).strip("_").lower() or "feature"
    content = OUTCOME_TEMPLATE.format(
        feature_id=feature_id,
        title=title,
        flag=f"{slug}_enabled",
    )
    path.write_text(content, encoding="utf-8")
    return path
