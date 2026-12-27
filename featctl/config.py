"""Repository configuration (.featctl.toml) and risk-tier classification."""

from __future__ import annotations

import re
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from featctl import FeatctlError

RiskTier = Literal["tier_1", "tier_2", "tier_3"]
TIER_ORDER: dict[RiskTier, int] = {"tier_1": 1, "tier_2": 2, "tier_3": 3}
VALID_FORGES = {"github", "gitlab", "local"}


@dataclass(frozen=True)
class ForgeConfig:
    provider: str = "github"
    auto_merge: str = "off"
    base_branch: str = "main"


@dataclass(frozen=True)
class PreviewConfig:
    provider: str = "command"
    up_command: str = ""
    url_pattern: str = "https://preview-{id}.local"


@dataclass(frozen=True)
class VerificationConfig:
    l1_command: str = ""
    l2_command: str = ""
    l3_e2e_command: str = ""
    mutation_min_kill_rate: float = 0.80
    protected_invariant_paths: tuple[str, ...] = ("tests/invariants/**", "ontology/**")
    lockfiles: tuple[str, ...] = (
        "uv.lock",
        "package-lock.json",
        "pnpm-lock.yaml",
        "poetry.lock",
        "Cargo.lock",
    )


@dataclass(frozen=True)
class RiskRulesConfig:
    tier3_paths: tuple[str, ...] = ("src/ledger/**", "src/auth/**", "migrations/irreversible/**")
    tier2_paths: tuple[str, ...] = ("migrations/**", "api/schema/**", "openapi/**")


@dataclass(frozen=True)
class Settings:
    version: int = 2
    forge: ForgeConfig = field(default_factory=ForgeConfig)
    preview: PreviewConfig = field(default_factory=PreviewConfig)
    verification: VerificationConfig = field(default_factory=VerificationConfig)
    risk_rules: RiskRulesConfig = field(default_factory=RiskRulesConfig)


DEFAULT_TOML = """\
version = 2

[forge]
provider = "{provider}"       # "github" | "gitlab" | "local"
auto_merge = "off"            # Hard-enforced; any other value fails validation
base_branch = "main"

[preview]
provider = "command"
up_command = ""               # e.g. "./scripts/preview-up.sh"
url_pattern = "https://preview-{{id}}.local"

[verification]
l1_command = ""               # e.g. "pytest tests/unit && ruff check ."
l2_command = ""               # e.g. "pytest tests/invariants"
l3_e2e_command = ""           # e.g. "pytest tests/e2e"
mutation_min_kill_rate = 0.80
protected_invariant_paths = ["tests/invariants/**", "ontology/**"]
lockfiles = ["uv.lock", "package-lock.json", "pnpm-lock.yaml", "poetry.lock", "Cargo.lock"]

[risk_rules]
tier3_paths = ["src/ledger/**", "src/auth/**", "migrations/irreversible/**"]
tier2_paths = ["migrations/**", "api/schema/**", "openapi/**"]
"""


def _as_str_tuple(val: object, field_name: str) -> tuple[str, ...]:
    if not isinstance(val, list) or not all(isinstance(x, str) for x in val):
        raise FeatctlError(f"Config field '{field_name}' must be a list of strings.")
    return tuple(val)


def load_settings(root: Path) -> Settings:
    """Load and validate .featctl.toml from repository root."""
    cfg_path = root / ".featctl.toml"
    if not cfg_path.exists():
        return Settings()
    if cfg_path.is_symlink():
        raise FeatctlError(".featctl.toml must not be a symlink.")
    try:
        raw = tomllib.loads(cfg_path.read_text(encoding="utf-8"))
    except tomllib.TOMLDecodeError as exc:
        raise FeatctlError(f"Invalid .featctl.toml: {exc}") from exc

    version = raw.get("version", 2)
    if version != 2:
        raise FeatctlError(f"Unsupported .featctl.toml version: {version} (expected 2).")

    f_raw = raw.get("forge", {})
    provider = str(f_raw.get("provider", "github"))
    if provider not in VALID_FORGES:
        raise FeatctlError(f"Unsupported forge.provider '{provider}'; expected one of {sorted(VALID_FORGES)}.")
    auto_merge = str(f_raw.get("auto_merge", "off"))
    if auto_merge != "off":
        raise FeatctlError("forge.auto_merge must remain 'off'; featctl never auto-merges pull requests.")
    base_branch = str(f_raw.get("base_branch", "main")).strip() or "main"

    p_raw = raw.get("preview", {})
    v_raw = raw.get("verification", {})
    r_raw = raw.get("risk_rules", {})

    min_kill = float(v_raw.get("mutation_min_kill_rate", 0.80))
    if not (0.0 <= min_kill <= 1.0):
        raise FeatctlError("verification.mutation_min_kill_rate must be between 0.0 and 1.0.")

    defaults_v = VerificationConfig()
    defaults_r = RiskRulesConfig()

    return Settings(
        version=2,
        forge=ForgeConfig(provider=provider, auto_merge="off", base_branch=base_branch),
        preview=PreviewConfig(
            provider=str(p_raw.get("provider", "command")),
            up_command=str(p_raw.get("up_command", "")),
            url_pattern=str(p_raw.get("url_pattern", "https://preview-{id}.local")),
        ),
        verification=VerificationConfig(
            l1_command=str(v_raw.get("l1_command", "")),
            l2_command=str(v_raw.get("l2_command", "")),
            l3_e2e_command=str(v_raw.get("l3_e2e_command", "")),
            mutation_min_kill_rate=min_kill,
            protected_invariant_paths=_as_str_tuple(
                v_raw.get("protected_invariant_paths", list(defaults_v.protected_invariant_paths)),
                "verification.protected_invariant_paths",
            ),
            lockfiles=_as_str_tuple(
                v_raw.get("lockfiles", list(defaults_v.lockfiles)),
                "verification.lockfiles",
            ),
        ),
        risk_rules=RiskRulesConfig(
            tier3_paths=_as_str_tuple(
                r_raw.get("tier3_paths", list(defaults_r.tier3_paths)),
                "risk_rules.tier3_paths",
            ),
            tier2_paths=_as_str_tuple(
                r_raw.get("tier2_paths", list(defaults_r.tier2_paths)),
                "risk_rules.tier2_paths",
            ),
        ),
    )


def glob_match(path: str, pattern: str) -> bool:
    """Match a POSIX relative path against a glob pattern supporting `**`."""
    norm_path = path.replace("\\", "/").lstrip("./")
    norm_pat = pattern.replace("\\", "/").lstrip("./")
    parts = norm_pat.split("**")
    regex_parts = []
    for part in parts:
        escaped = re.escape(part)
        escaped = escaped.replace(r"\*", "[^/]*").replace(r"\?", "[^/]")
        regex_parts.append(escaped)
    regex = "^" + ".*".join(regex_parts) + "$"
    # Also allow `dir/**` to match `dir/file.py` and `**/foo` to match `foo`
    regex = regex.replace("/.*", "(?:/.*)?").replace(".*/", "(?:.*/)?")
    return re.match(regex, norm_path) is not None


def matches_any(path: str, patterns: tuple[str, ...]) -> bool:
    return any(glob_match(path, pat) for pat in patterns)


def classify_risk(
    changed_files: list[str],
    rules: RiskRulesConfig,
    declared_tier: RiskTier = "tier_1",
) -> tuple[RiskTier, list[str]]:
    """Compute effective risk tier with strict anti-downgrade enforcement."""
    reasons: list[str] = []
    detected: RiskTier = "tier_1"

    tier3_hits = [f for f in changed_files if matches_any(f, rules.tier3_paths)]
    if tier3_hits:
        detected = "tier_3"
        reasons.append(f"Touches tier_3 paths: {', '.join(tier3_hits[:5])}")
    else:
        tier2_hits = [f for f in changed_files if matches_any(f, rules.tier2_paths)]
        if tier2_hits:
            detected = "tier_2"
            reasons.append(f"Touches tier_2 paths: {', '.join(tier2_hits[:5])}")

    if TIER_ORDER[declared_tier] > TIER_ORDER[detected]:
        reasons.append(f"Escalated by outcome.md declaration ({declared_tier})")
        return declared_tier, reasons
    if TIER_ORDER[detected] > TIER_ORDER[declared_tier]:
        reasons.append(f"Anti-downgrade elevated {declared_tier} -> {detected}")
    return detected, reasons
