"""Four-layer repository verification runner, invariant traceability matrix, and privacy scanner."""

from __future__ import annotations

import json
import os
import re
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from featctl.config import RiskTier, VerificationConfig, glob_match, matches_any
from featctl.outcome import InvariantItem

MIN_SECRET_LEN = 8
_SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("private_key", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("github_token", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b")),
    ("github_pat", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
    ("aws_access_key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("openai_or_anthropic_key", re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_\-]{20,}\b")),
    ("google_api_key", re.compile(r"\bAIza[0-9A-Za-z_\-]{35}\b")),
    ("slack_token", re.compile(r"\bxox[baprs]-[0-9A-Za-z\-]{10,}\b")),
    ("stripe_live_key", re.compile(r"\bsk_live_[0-9A-Za-z]{16,}\b")),
)
_TEST_FILE_RE = re.compile(r"(?:^|/)(?:tests?|__tests__|spec)/|\.(?:test|spec)\.[a-z0-9]+$|_test\.py$", re.IGNORECASE)


@dataclass(frozen=True)
class LayerResult:
    status: str  # "pass" | "fail" | "skipped" | "skipped_env"
    exit_code: int
    duration_ms: int
    details: dict[str, Any]


def run_shell_layer(
    command: str,
    cwd: Path,
    timeout_sec: int = 300,
    *,
    requires_env: tuple[str, ...] = (),
    extra_env: dict[str, str] | None = None,
    ci_strict: bool | None = None,
) -> LayerResult:
    """Run a configured repository verification command with env capability checks and JSON metric parsing."""
    if not command.strip():
        return LayerResult(status="skipped", exit_code=0, duration_ms=0, details={"reason": "not configured"})

    env = dict(os.environ)
    if extra_env:
        env.update(extra_env)

    missing_env = [var for var in requires_env if not env.get(var, "").strip()]
    if missing_env:
        is_ci = ci_strict if ci_strict is not None else (env.get("CI", "").lower() in ("1", "true", "yes"))
        status = "fail" if is_ci else "skipped_env"
        return LayerResult(
            status=status,
            exit_code=1 if is_ci else 0,
            duration_ms=0,
            details={"reason": "missing_env", "missing_env": missing_env},
        )

    start = time.monotonic()
    try:
        proc = subprocess.run(
            ["bash", "-lc", command],
            cwd=cwd,
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            check=False,
        )
    except subprocess.TimeoutExpired:
        elapsed = int((time.monotonic() - start) * 1000)
        return LayerResult(
            status="fail",
            exit_code=124,
            duration_ms=elapsed,
            details={"error": f"Command timed out after {timeout_sec}s"},
        )

    elapsed = int((time.monotonic() - start) * 1000)
    details: dict[str, Any] = {}
    stdout = proc.stdout.strip()
    if stdout:
        last_line = stdout.splitlines()[-1].strip()
        if last_line.startswith("{") and last_line.endswith("}"):
            try:
                parsed = json.loads(last_line)
                if isinstance(parsed, dict):
                    details.update(parsed)
            except json.JSONDecodeError:
                pass

    status = "pass" if proc.returncode == 0 else "fail"
    if status == "fail":
        details["stderr_tail"] = (proc.stderr.strip() or stdout)[-400:]
    return LayerResult(status=status, exit_code=proc.returncode, duration_ms=elapsed, details=details)


def resolve_scoped_l2(
    changed_files: list[str],
    cfg: VerificationConfig,
) -> tuple[str, list[str]]:
    """Map changed files to scoped L2 test command(s) via cfg.scoped_test_map."""
    commands: list[str] = []
    matched_rules: list[str] = []
    for pattern, cmd in cfg.scoped_test_map:
        if any(glob_match(f, pattern) for f in changed_files):
            matched_rules.append(pattern)
            if cmd not in commands:
                commands.append(cmd)
    return " && ".join(commands), matched_rules


def build_invariant_matrix(
    root: Path,
    invariant_items: tuple[InvariantItem, ...],
    changed_files: list[str],
) -> dict[str, Any]:
    """Scan changed test files for INV-XX references to build an auditable coverage matrix."""
    if not invariant_items:
        return {"total": 0, "covered": 0, "coverage_rate": 1.0, "items": []}

    test_files = [f for f in changed_files if _TEST_FILE_RE.search(f)]
    file_contents: dict[str, str] = {}
    for rel in test_files:
        p = root / rel
        if p.exists() and p.is_file() and not p.is_symlink():
            try:
                file_contents[rel] = p.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue

    rows: list[dict[str, Any]] = []
    covered_count = 0
    for inv in invariant_items:
        pattern = re.compile(rf"\b{re.escape(inv.id)}\b", re.IGNORECASE)
        hits = [rel for rel, text in file_contents.items() if pattern.search(text)]
        covered = len(hits) > 0
        if covered:
            covered_count += 1
        rows.append(
            {
                "id": inv.id,
                "text": inv.text,
                "covered": covered,
                "evidence_files": sorted(hits),
            }
        )

    total = len(invariant_items)
    return {
        "total": total,
        "covered": covered_count,
        "coverage_rate": round(covered_count / total, 2) if total else 1.0,
        "items": rows,
    }


def run_verification_funnel(
    root: Path,
    cfg: VerificationConfig,
    changed_files: list[str],
    risk_tier: RiskTier,
    builder_actor: str,
    checker_actor: str,
    *,
    scoped: bool = False,
    invariant_items: tuple[InvariantItem, ...] = (),
) -> dict[str, Any]:
    """Execute L1-L4 repository-native verification layers + invariant coverage matrix."""
    l1 = run_shell_layer(cfg.l1_command, root, requires_env=cfg.l1_requires_env)

    l2_cmd = cfg.l2_command
    l2_scoped_rules: list[str] = []
    l2_is_scoped = False
    if scoped and cfg.scoped_test_map:
        scoped_cmd, l2_scoped_rules = resolve_scoped_l2(changed_files, cfg)
        if scoped_cmd:
            l2_cmd = scoped_cmd
            l2_is_scoped = True

    l2 = run_shell_layer(l2_cmd, root, requires_env=cfg.l2_requires_env)
    l3 = run_shell_layer(cfg.l3_e2e_command, root, requires_env=cfg.l3_requires_env)

    # Enforce mutation kill rate gate on Tier 2 / Tier 3 when reported by L3
    l3_status = l3.status
    l3_details = dict(l3.details)
    kill_rate = l3_details.get("mutation_kill_rate")
    if isinstance(kill_rate, (int, float)) and risk_tier in ("tier_2", "tier_3"):
        if float(kill_rate) < cfg.mutation_min_kill_rate:
            l3_status = "fail"
            l3_details["mutation_gate_error"] = (
                f"mutation_kill_rate {kill_rate:.2f} < minimum {cfg.mutation_min_kill_rate:.2f}"
            )

    # L4: Continuous Integration tamper & role separation check
    touched_invariants = [f for f in changed_files if matches_any(f, cfg.protected_invariant_paths)]
    distinct_checker = bool(checker_actor) and (checker_actor != builder_actor)
    tamper_ok = (not touched_invariants) or distinct_checker

    l4_status = "pass" if tamper_ok else "fail"
    l4_details: dict[str, Any] = {
        "status": l4_status,
        "protected_invariants_touched": touched_invariants,
        "protected_invariants_untouched_by_builder": not touched_invariants,
        "independent_checker_verified": distinct_checker,
    }
    if not tamper_ok:
        l4_details["error"] = (
            "Protected invariant paths were modified without an independent Product Checker sign-off."
        )

    l2_payload: dict[str, Any] = {
        "status": l2.status,
        "exit_code": l2.exit_code,
        "duration_ms": l2.duration_ms,
        **l2.details,
    }
    if l2_is_scoped:
        l2_payload["scoped"] = True
        l2_payload["matched_rules"] = l2_scoped_rules

    return {
        "l1_static_and_contracts": {
            "status": l1.status,
            "exit_code": l1.exit_code,
            "duration_ms": l1.duration_ms,
            **l1.details,
        },
        "l2_invariants_property_tests": l2_payload,
        "l3_e2e_and_mutation": {
            "status": l3_status,
            "exit_code": l3.exit_code,
            "duration_ms": l3.duration_ms,
            **l3_details,
        },
        "l4_ci_tamper_check": l4_details,
        "invariant_matrix": build_invariant_matrix(root, invariant_items, changed_files),
    }


def _load_dotenv_secrets(root: Path) -> list[str]:
    secrets: list[str] = []
    for name in (".env", ".env.local"):
        env_path = root / name
        if not env_path.exists() or env_path.is_symlink():
            continue
        for raw_line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            _, value = line.split("=", 1)
            val = value.strip().strip("'\"")
            if len(val) >= MIN_SECRET_LEN and not val.startswith("http"):
                secrets.append(val)
    return secrets


def scan_privacy(text: str, root: Path | None = None) -> list[str]:
    """Deterministic privacy scanner returning sorted secret categories without exposing plaintext."""
    findings: set[str] = set()
    for category, pattern in _SECRET_PATTERNS:
        if pattern.search(text):
            findings.add(category)
    if root is not None:
        for secret in _load_dotenv_secrets(root):
            if secret in text:
                findings.add("dotenv_secret")
                break
    return sorted(findings)
