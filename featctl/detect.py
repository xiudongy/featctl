"""Zero-dependency repository toolchain detector for `featctl init --detect`."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any


def _toml_str(value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def _toml_list(items: list[str]) -> str:
    return "[" + ", ".join(_toml_str(item) for item in items) + "]"


def _detect_migration_dirs(root: Path) -> list[str]:
    patterns: list[str] = []
    seen: set[str] = set()
    candidates = [
        ("migrations", "migrations/**"),
        ("alembic/versions", "alembic/versions/**"),
        ("prisma/migrations", "prisma/migrations/**"),
        ("db/migrate", "db/migrate/**"),
    ]
    for rel, pat in candidates:
        if (root / rel).is_dir() and pat not in seen:
            patterns.append(pat)
            seen.add(pat)

    # Detect monorepo nested migrations (e.g. packages/storage-cloudflare/migrations).
    for base_name in ("packages", "apps", "services"):
        base_dir = root / base_name
        if not base_dir.is_dir():
            continue
        for child in sorted(base_dir.iterdir()):
            if not child.is_dir() or child.is_symlink():
                continue
            mig_dir = child / "migrations"
            if mig_dir.is_dir() and not mig_dir.is_symlink():
                pat = f"{base_name}/{child.name}/migrations/**"
                if pat not in seen:
                    patterns.append(pat)
                    seen.add(pat)

    if not patterns:
        patterns = ["migrations/**", "**/migrations/**"]
    return patterns


def _detect_node(root: Path) -> dict[str, Any] | None:
    pkg_path = root / "package.json"
    if not pkg_path.is_file() or pkg_path.is_symlink():
        return None
    try:
        pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(pkg, dict):
        return None
    scripts = pkg.get("scripts")
    if not isinstance(scripts, dict):
        scripts = {}

    if (root / "pnpm-lock.yaml").exists() or (root / "pnpm-workspace.yaml").exists():
        runner = "pnpm"
    elif (root / "yarn.lock").exists():
        runner = "yarn"
    elif (root / "bun.lockb").exists() or (root / "bun.lock").exists():
        runner = "bun"
    else:
        runner = "npm"

    def run_cmd(name: str) -> str:
        return f"{runner} run {name}"

    l1_parts: list[str] = []
    for key in sorted(scripts):
        if key.startswith("check:") and isinstance(scripts[key], str):
            l1_parts.append(run_cmd(key))
    for key in ("lint", "typecheck"):
        if key in scripts:
            l1_parts.append(run_cmd(key))
    if not l1_parts and "check" in scripts:
        l1_parts.append(run_cmd("check"))

    l2_cmd = run_cmd("test") if "test" in scripts else ""

    l3_parts: list[str] = []
    for key in sorted(scripts):
        if re.match(r"^(?:test:(?:e2e|smoke|template-smoke|integration)|e2e)$", key):
            l3_parts.append(run_cmd(key))

    scoped: dict[str, str] = {}
    if runner == "pnpm":
        for group in ("packages", "apps"):
            group_dir = root / group
            if not group_dir.is_dir():
                continue
            for child in sorted(group_dir.iterdir()):
                child_pkg = child / "package.json"
                if not child.is_dir() or child.is_symlink() or not child_pkg.is_file():
                    continue
                try:
                    sub = json.loads(child_pkg.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    continue
                sub_name = sub.get("name")
                sub_scripts = sub.get("scripts") if isinstance(sub.get("scripts"), dict) else {}
                if isinstance(sub_name, str) and sub_name.strip() and "test" in sub_scripts:
                    scoped[f"{group}/{child.name}/**"] = f"pnpm --filter {sub_name.strip()} test"

    return {
        "ecosystem": f"node ({runner})",
        "l1_command": " && ".join(l1_parts),
        "l2_command": l2_cmd,
        "l3_e2e_command": " && ".join(l3_parts),
        "scoped_test_map": scoped,
    }


def _detect_python(root: Path) -> dict[str, Any] | None:
    pyproject = root / "pyproject.toml"
    has_py = pyproject.is_file() or (root / "pytest.ini").is_file() or (root / "setup.py").is_file()
    if not has_py:
        return None
    text = pyproject.read_text(encoding="utf-8", errors="ignore") if pyproject.is_file() else ""
    prefix = "uv run " if (root / "uv.lock").exists() else ""

    l1_parts: list[str] = []
    if "ruff" in text:
        l1_parts.append(f"{prefix}ruff check .")
    if "pyright" in text:
        l1_parts.append(f"{prefix}pyright")
    elif "mypy" in text:
        l1_parts.append(f"{prefix}mypy .")

    l2_cmd = f"{prefix}pytest -q" if ("pytest" in text or (root / "tests").is_dir()) else ""
    return {
        "ecosystem": "python",
        "l1_command": " && ".join(l1_parts),
        "l2_command": l2_cmd,
        "l3_e2e_command": "",
        "scoped_test_map": {},
    }


def _detect_go(root: Path) -> dict[str, Any] | None:
    if not (root / "go.mod").is_file():
        return None
    return {
        "ecosystem": "go",
        "l1_command": "go vet ./...",
        "l2_command": "go test ./...",
        "l3_e2e_command": "",
        "scoped_test_map": {},
    }


def _detect_rust(root: Path) -> dict[str, Any] | None:
    if not (root / "Cargo.toml").is_file():
        return None
    return {
        "ecosystem": "rust",
        "l1_command": "cargo clippy --all-targets",
        "l2_command": "cargo test",
        "l3_e2e_command": "",
        "scoped_test_map": {},
    }


def detect_repo_profile(root: Path) -> dict[str, Any]:
    """Inspect repository files and infer runnable verification & migration rules."""
    profile = (
        _detect_node(root)
        or _detect_python(root)
        or _detect_go(root)
        or _detect_rust(root)
        or {
            "ecosystem": "generic",
            "l1_command": "",
            "l2_command": "",
            "l3_e2e_command": "",
            "scoped_test_map": {},
        }
    )
    migration_paths = _detect_migration_dirs(root)
    tier2_paths = list(dict.fromkeys([*migration_paths, "api/schema/**", "openapi/**"]))
    profile["migration_paths"] = migration_paths
    profile["tier2_paths"] = tier2_paths
    return profile


def render_detected_toml(root: Path, *, provider: str, enforce_checker: bool = False) -> tuple[str, dict[str, Any]]:
    """Render a populated .featctl.toml based on detected repository scripts and layout."""
    profile = detect_repo_profile(root)
    has_verification = bool(profile["l1_command"] or profile["l2_command"])
    scoped_lines: list[str] = []
    for pattern, cmd in profile["scoped_test_map"].items():
        scoped_lines.append(f"{_toml_str(pattern)} = {_toml_str(cmd)}")
    if not scoped_lines:
        scoped_lines.append('# "src/domains/example/**" = "pytest tests/test_example.py"')

    toml = f"""\
version = 2

[forge]
provider = {_toml_str(provider)}       # "github" | "gitlab" | "local"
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
l1_command = {_toml_str(profile['l1_command'])}
l2_command = {_toml_str(profile['l2_command'])}
l3_e2e_command = {_toml_str(profile['l3_e2e_command'])}
l1_requires_env = []
l2_requires_env = []
l3_requires_env = []
require_configured_for_tier2 = {'true' if has_verification else 'false'}
mutation_min_kill_rate = 0.80
protected_invariant_paths = ["tests/invariants/**", "ontology/**"]
migration_paths = {_toml_list(profile['migration_paths'])}
ui_paths = ["**/*.html", "**/*.css", "**/*.scss", "**/*.jsx", "**/*.tsx", "**/*.vue", "**/*.svelte"]
require_visual_evidence = "auto"   # "auto" | "always" | "off"
lockfiles = ["uv.lock", "package-lock.json", "pnpm-lock.yaml", "poetry.lock", "Cargo.lock"]

[verification.scoped_test_map]
{chr(10).join(scoped_lines)}

[risk_rules]
tier3_paths = ["src/ledger/**", "src/auth/**", "migrations/irreversible/**"]
tier2_paths = {_toml_list(profile['tier2_paths'])}

[checker]
command = ""                  # e.g. "codex exec --full-auto - < $FEATCTL_PROMPT_PATH"
enforce = {'true' if enforce_checker else 'false'}               # Set true to block `featctl ship` until Checker approves HEAD
run_verification = {'true' if has_verification else 'false'}      # Run L1/L2/L3 during `featctl check --pack` and embed machine results
timeout_sec = 600
"""
    return toml, profile
