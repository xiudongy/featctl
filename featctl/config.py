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
VALID_VISUAL_MODES = {"auto", "always", "off"}


@dataclass(frozen=True)
class ForgeConfig:
    provider: str = "github"
    auto_merge: str = "off"
    base_branch: str = "main"


@dataclass(frozen=True)
class WorktreeConfig:
    fetch_base: bool = True
    setup_command: str = ""
    setup_timeout_sec: int = 120


@dataclass(frozen=True)
class PreviewConfig:
    provider: str = "command"
    up_command: str = ""
    smoke_command: str = ""
    url_pattern: str = "https://preview-{id}.local"
    env: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class VerificationConfig:
    l1_command: str = ""
    l2_command: str = ""
    l3_e2e_command: str = ""
    l1_requires_env: tuple[str, ...] = ()
    l2_requires_env: tuple[str, ...] = ()
    l3_requires_env: tuple[str, ...] = ()
    scoped_test_map: tuple[tuple[str, str], ...] = ()
    require_configured_for_tier2: bool = False
    mutation_min_kill_rate: float = 0.80
    protected_invariant_paths: tuple[str, ...] = ("tests/invariants/**", "ontology/**")
    migration_paths: tuple[str, ...] = ("migrations/**", "**/migrations/**", "alembic/versions/**")
    ui_paths: tuple[str, ...] = (
        "**/*.html",
        "**/*.css",
        "**/*.scss",
        "**/*.jsx",
        "**/*.tsx",
        "**/*.vue",
        "**/*.svelte",
    )
    require_visual_evidence: str = "auto"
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
class CheckerConfig:
    command: str = ""
    enforce: bool = False
    run_verification: bool = False
    timeout_sec: int = 600


@dataclass(frozen=True)
class Settings:
    version: int = 2
    forge: ForgeConfig = field(default_factory=ForgeConfig)
    worktree: WorktreeConfig = field(default_factory=WorktreeConfig)
    preview: PreviewConfig = field(default_factory=PreviewConfig)
    verification: VerificationConfig = field(default_factory=VerificationConfig)
    risk_rules: RiskRulesConfig = field(default_factory=RiskRulesConfig)
    checker: CheckerConfig = field(default_factory=CheckerConfig)


DEFAULT_TOML = """\
version = 2

[forge]
provider = "{provider}"       # "github" | "gitlab" | "local"
auto_merge = "off"            # Hard-enforced; any other value fails validation
base_branch = "main"

[worktree]
fetch_base = true             # Fetch origin/<base_branch> before branching a new worktree
setup_command = ""            # Optional non-interactive worktree bootstrap hook
setup_timeout_sec = 120

[preview]
provider = "command"
up_command = ""               # e.g. "./scripts/preview-up.sh"
smoke_command = ""            # e.g. "curl -sf $FEATCTL_PREVIEW_URL/health"
url_pattern = "https://preview-{{id}}.local"

[verification]
l1_command = ""               # e.g. "pytest tests/unit && ruff check ."
l2_command = ""               # e.g. "pytest tests/invariants"
l3_e2e_command = ""           # e.g. "pytest tests/e2e"
l1_requires_env = []          # e.g. ["CLOUDFLARE_API_TOKEN"]
l2_requires_env = []
l3_requires_env = []
require_configured_for_tier2 = false
mutation_min_kill_rate = 0.80
protected_invariant_paths = ["tests/invariants/**", "ontology/**"]
migration_paths = ["migrations/**", "**/migrations/**", "alembic/versions/**"]
ui_paths = ["**/*.html", "**/*.css", "**/*.scss", "**/*.jsx", "**/*.tsx", "**/*.vue", "**/*.svelte"]
require_visual_evidence = "auto"   # "auto" | "always" | "off"
lockfiles = ["uv.lock", "package-lock.json", "pnpm-lock.yaml", "poetry.lock", "Cargo.lock"]

[verification.scoped_test_map]
# "src/domains/mcp/**" = "pytest tests/test_mcp.py"

[risk_rules]
tier3_paths = ["src/ledger/**", "src/auth/**", "migrations/irreversible/**"]
tier2_paths = ["migrations/**", "api/schema/**", "openapi/**"]

[checker]
command = ""                  # e.g. "codex exec --full-auto - < $FEATCTL_PROMPT_PATH"
enforce = false               # Set true to block `featctl ship` until Checker approves HEAD
run_verification = false      # Set true to run L1/L2/L3 during `featctl check --pack`
timeout_sec = 600
"""


def _as_str_tuple(val: object, field_name: str) -> tuple[str, ...]:
    if not isinstance(val, list) or not all(isinstance(x, str) for x in val):
        raise FeatctlError(f"Config field '{field_name}' must be a list of strings.")
    return tuple(val)


def _as_bool(val: object, field_name: str) -> bool:
    if not isinstance(val, bool):
        raise FeatctlError(f"Config field '{field_name}' must be a boolean.")
    return val


def _as_positive_int(val: object, field_name: str) -> int:
    if isinstance(val, bool) or not isinstance(val, int) or val < 1:
        raise FeatctlError(f"Config field '{field_name}' must be a positive integer.")
    return val


def _as_str_map_tuple(val: object, field_name: str) -> tuple[tuple[str, str], ...]:
    if not isinstance(val, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in val.items()):
        raise FeatctlError(f"Config field '{field_name}' must be a table of string key/value pairs.")
    return tuple((k, v) for k, v in val.items())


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
    if version not in (2, 3, 4):
        raise FeatctlError(f"Unsupported .featctl.toml version: {version} (expected 2, 3, or 4).")

    f_raw = raw.get("forge", {})
    provider = str(f_raw.get("provider", "github"))
    if provider not in VALID_FORGES:
        raise FeatctlError(f"Unsupported forge.provider '{provider}'; expected one of {sorted(VALID_FORGES)}.")
    auto_merge = str(f_raw.get("auto_merge", "off"))
    if auto_merge != "off":
        raise FeatctlError("forge.auto_merge must remain 'off'; featctl never auto-merges pull requests.")
    base_branch = str(f_raw.get("base_branch", "main")).strip() or "main"

    w_raw = raw.get("worktree", {})
    if not isinstance(w_raw, dict):
        raise FeatctlError("Config section '[worktree]' must be a table.")
    p_raw = raw.get("preview", {})
    v_raw = raw.get("verification", {})
    r_raw = raw.get("risk_rules", {})
    c_raw = raw.get("checker", {})
    if not isinstance(c_raw, dict):
        raise FeatctlError("Config section '[checker]' must be a table.")

    min_kill = float(v_raw.get("mutation_min_kill_rate", 0.80))
    if not (0.0 <= min_kill <= 1.0):
        raise FeatctlError("verification.mutation_min_kill_rate must be between 0.0 and 1.0.")
    visual_mode = str(v_raw.get("require_visual_evidence", "auto")).strip().lower()
    if visual_mode not in VALID_VISUAL_MODES:
        raise FeatctlError(
            f"Unsupported verification.require_visual_evidence '{visual_mode}'; "
            f"expected one of {sorted(VALID_VISUAL_MODES)}."
        )

    defaults_w = WorktreeConfig()
    defaults_v = VerificationConfig()
    defaults_r = RiskRulesConfig()
    defaults_c = CheckerConfig()

    return Settings(
        version=int(version),
        forge=ForgeConfig(provider=provider, auto_merge="off", base_branch=base_branch),
        worktree=WorktreeConfig(
            fetch_base=_as_bool(w_raw.get("fetch_base", defaults_w.fetch_base), "worktree.fetch_base"),
            setup_command=str(w_raw.get("setup_command", defaults_w.setup_command)),
            setup_timeout_sec=_as_positive_int(
                w_raw.get("setup_timeout_sec", defaults_w.setup_timeout_sec),
                "worktree.setup_timeout_sec",
            ),
        ),
        preview=PreviewConfig(
            provider=str(p_raw.get("provider", "command")),
            up_command=str(p_raw.get("up_command", "")),
            smoke_command=str(p_raw.get("smoke_command", "")),
            url_pattern=str(p_raw.get("url_pattern", "https://preview-{id}.local")),
            env=_as_str_map_tuple(p_raw.get("env", {}), "preview.env"),
        ),
        verification=VerificationConfig(
            l1_command=str(v_raw.get("l1_command", "")),
            l2_command=str(v_raw.get("l2_command", "")),
            l3_e2e_command=str(v_raw.get("l3_e2e_command", "")),
            l1_requires_env=_as_str_tuple(v_raw.get("l1_requires_env", []), "verification.l1_requires_env"),
            l2_requires_env=_as_str_tuple(v_raw.get("l2_requires_env", []), "verification.l2_requires_env"),
            l3_requires_env=_as_str_tuple(v_raw.get("l3_requires_env", []), "verification.l3_requires_env"),
            scoped_test_map=_as_str_map_tuple(
                v_raw.get("scoped_test_map", {}),
                "verification.scoped_test_map",
            ),
            require_configured_for_tier2=_as_bool(
                v_raw.get("require_configured_for_tier2", defaults_v.require_configured_for_tier2),
                "verification.require_configured_for_tier2",
            ),
            mutation_min_kill_rate=min_kill,
            protected_invariant_paths=_as_str_tuple(
                v_raw.get("protected_invariant_paths", list(defaults_v.protected_invariant_paths)),
                "verification.protected_invariant_paths",
            ),
            migration_paths=_as_str_tuple(
                v_raw.get("migration_paths", list(defaults_v.migration_paths)),
                "verification.migration_paths",
            ),
            ui_paths=_as_str_tuple(
                v_raw.get("ui_paths", list(defaults_v.ui_paths)),
                "verification.ui_paths",
            ),
            require_visual_evidence=visual_mode,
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
        checker=CheckerConfig(
            command=str(c_raw.get("command", defaults_c.command)),
            enforce=_as_bool(
                c_raw.get("enforce", defaults_c.enforce),
                "checker.enforce",
            ),
            run_verification=_as_bool(
                c_raw.get("run_verification", defaults_c.run_verification),
                "checker.run_verification",
            ),
            timeout_sec=_as_positive_int(
                c_raw.get("timeout_sec", defaults_c.timeout_sec),
                "checker.timeout_sec",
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


def explain_risk(
    changed_files: list[str],
    rules: RiskRulesConfig,
    declared_tier: RiskTier = "tier_1",
) -> dict[str, object]:
    """Return a transparent breakdown of which files matched which risk rules."""
    tier3_matches: list[dict[str, str]] = []
    tier2_matches: list[dict[str, str]] = []
    for f in changed_files:
        for pat in rules.tier3_paths:
            if glob_match(f, pat):
                tier3_matches.append({"file": f, "rule": pat})
                break
        else:
            for pat in rules.tier2_paths:
                if glob_match(f, pat):
                    tier2_matches.append({"file": f, "rule": pat})
                    break
    effective, reasons = classify_risk(changed_files, rules, declared_tier)
    return {
        "declared_tier": declared_tier,
        "effective_tier": effective,
        "changed_file_count": len(changed_files),
        "tier3_matches": tier3_matches,
        "tier2_matches": tier2_matches,
        "reasons": reasons,
    }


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
