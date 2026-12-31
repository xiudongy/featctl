"""Four-layer repository verification runner, visual evidence collector, invariant matrix, and privacy scanner."""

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
from featctl.evidence import artifact_digest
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
_SCREENSHOT_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
_VIDEO_EXTS = {".webm", ".mp4"}


@dataclass(frozen=True)
class LayerResult:
    status: str  # "pass" | "fail" | "skipped" | "skipped_env"
    exit_code: int
    duration_ms: int
    details: dict[str, Any]

    def payload(self) -> dict[str, Any]:
        result: dict[str, Any] = {
            "status": self.status, "exit_code": self.exit_code, "duration_ms": self.duration_ms,
        }
        for field in ("reason", "missing_env", "error"):
            if field in self.details:
                result[field] = self.details[field]
        return result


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
                    details["report"] = parsed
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
    *,
    checker_review: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Combine changed test file INV-XX references with active Checker passing probes."""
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

    checker_by_inv: dict[str, list[str]] = {}
    if isinstance(checker_review, dict) and checker_review.get("verdict") in ("approve", "request_changes"):
        raw_checks = checker_review.get("checks_run", [])
        if isinstance(raw_checks, list):
            for row in raw_checks:
                if not isinstance(row, dict):
                    continue
                if str(row.get("status", "")).lower() != "pass":
                    continue
                inv_id = str(row.get("inv", "")).strip().upper()
                case_name = str(row.get("case", "")).strip()
                if inv_id and case_name:
                    checker_by_inv.setdefault(inv_id, []).append(case_name)

    rows: list[dict[str, Any]] = []
    covered_count = 0
    for inv in invariant_items:
        pattern = re.compile(rf"\b{re.escape(inv.id)}\b", re.IGNORECASE)
        hits = [rel for rel, text in file_contents.items() if pattern.search(text)]
        checker_cases = sorted(set(checker_by_inv.get(inv.id.upper(), [])))
        covered = len(hits) > 0 or len(checker_cases) > 0
        if covered:
            covered_count += 1
        rows.append(
            {
                "id": inv.id,
                "text": inv.text,
                "covered": covered,
                "evidence_files": sorted(hits),
                "checker_cases": checker_cases,
            }
        )

    total = len(invariant_items)
    return {
        "total": total,
        "covered": covered_count,
        "coverage_rate": round(covered_count / total, 2) if total else 1.0,
        "items": rows,
    }


def _reported_checks(layer: LayerResult, fdir: Path | None) -> list[dict[str, str]]:
    """Keep optional runner observations separate from the command exit status."""
    rows = layer.details.get("report", {}).get("checks", [])
    if not isinstance(rows, list):
        return []  # Older runners use a numeric count.
    checks = []
    for row in rows:
        if not isinstance(row, dict) or not all(
            isinstance(row.get(k), str) and row[k].strip() for k in ("inv", "case", "status")
        ):
            checks.append({"inv": "?", "case": "invalid report", "status": "unknown"})
            continue
        check = {
            k: row[k] for k in ("inv", "case", "status", "observed", "state", "artifact")
            if isinstance(row.get(k), str)
        }
        if check["status"] not in ("pass", "fail", "skip", "skipped", "xfail", "pending"):
            check["status"] = "unknown"
        if check["status"] == "pass" and any(k in row and k not in check for k in ("observed", "state", "artifact")):
            check["status"] = "unknown"
        if check.get("artifact") and fdir:
            check["sha256"] = artifact_digest(fdir, check["artifact"])
        checks.append(check)
    return checks


def collect_visual_evidence(
    fdir: Path | None,
    changed_files: list[str],
    cfg: VerificationConfig,
    *,
    design_active: bool = False,
) -> dict[str, Any]:
    """Scan .featctl/<id>/artifacts/ for screenshot or video evidence."""
    ui_hits = [f for f in changed_files if matches_any(f, cfg.ui_paths)]
    mode = cfg.require_visual_evidence
    required = mode == "always" or (mode == "auto" and (design_active or bool(ui_hits)))

    items: list[dict[str, Any]] = []
    artifacts_dir = (fdir / "artifacts") if fdir is not None else None
    if fdir and artifacts_dir and artifacts_dir.is_dir() and not artifacts_dir.is_symlink():
        for path in sorted(artifacts_dir.rglob("*")):
            if not path.is_file() or path.is_symlink():
                continue
            ext = path.suffix.lower()
            if ext in _SCREENSHOT_EXTS:
                kind = "screenshot"
            elif ext in _VIDEO_EXTS:
                kind = "video"
            else:
                continue
            size = path.stat().st_size
            if size == 0:
                continue
            ref = path.relative_to(fdir).as_posix()
            items.append(
                {
                    "path": ref,
                    "kind": kind,
                    "size_bytes": size,
                    "sha256": artifact_digest(fdir, ref),
                }
            )

    screenshots = sum(1 for item in items if item["kind"] == "screenshot")
    videos = sum(1 for item in items if item["kind"] == "video")
    if items:
        status = "pass"
    elif required:
        status = "missing"
    else:
        status = "not_required"

    return {
        "status": status,
        "required": required,
        "ui_files_changed": ui_hits[:10],
        "count": len(items),
        "screenshots": screenshots,
        "videos": videos,
        "items": items,
    }


def run_machine_verification(
    root: Path,
    cfg: VerificationConfig,
    changed_files: list[str],
    risk_tier: RiskTier,
    *,
    scoped: bool = False,
    fdir: Path | None = None,
) -> dict[str, Any]:
    """Run configured L1/L2/L3 verification commands and return compact structured results."""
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

    layers = {
        "l1_static_and_contracts": l1,
        "l2_invariants_property_tests": l2,
        "l3_e2e_and_mutation": l3,
    }
    verification = {key: layer.payload() for key, layer in layers.items()}
    for key, layer in layers.items():
        checks = _reported_checks(layer, fdir)
        if checks:
            verification[key]["checks"] = checks
            if any(row["status"] == "fail" for row in checks):
                verification[key]["status"] = "fail"
        if layer.status == "fail" and layer.details.get("stderr_tail"):
            verification[key]["stderr_tail"] = layer.details["stderr_tail"]
    if l2_is_scoped:
        verification["l2_invariants_property_tests"].update(scoped=True, matched_rules=l2_scoped_rules)

    kill_rate = l3.details.get("report", {}).get("mutation_kill_rate")
    if isinstance(kill_rate, (int, float)):
        mutation = verification["l3_e2e_and_mutation"]
        mutation["mutation_kill_rate"] = kill_rate
        if risk_tier in ("tier_2", "tier_3") and not cfg.mutation_min_kill_rate <= kill_rate <= 1:
            mutation["status"] = "fail"
            mutation["mutation_gate_error"] = (
                f"mutation_kill_rate {kill_rate:.2f} outside [{cfg.mutation_min_kill_rate:.2f}, 1]"
            )
    return verification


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
    fdir: Path | None = None,
    design_active: bool = False,
    checker_review: dict[str, Any] | None = None,
    precomputed_layers: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Execute L1-L4 repository-native verification layers, invariant matrix, and visual evidence scan."""
    verification = (
        dict(precomputed_layers)
        if precomputed_layers is not None
        else run_machine_verification(
            root, cfg, changed_files, risk_tier, scoped=scoped, fdir=fdir
        )
    )

    # L4: Transparent audit of protected invariant paths (no artificial CLI approval blocker)
    touched_invariants = [f for f in changed_files if matches_any(f, cfg.protected_invariant_paths)]
    distinct_checker = bool(checker_actor) and (checker_actor != builder_actor)
    l4_status = "warn" if (touched_invariants and not distinct_checker) else "pass"
    l4_details: dict[str, Any] = {
        "status": l4_status,
        "protected_invariants_touched": touched_invariants,
        "protected_invariants_untouched_by_builder": not touched_invariants,
        "distinct_checker_actor": distinct_checker,
    }

    return {
        **verification,
        "l4_ci_tamper_check": l4_details,
        "invariant_matrix": build_invariant_matrix(
            root, invariant_items, changed_files, checker_review=checker_review
        ),
        "visual_evidence": collect_visual_evidence(
            fdir, changed_files, cfg, design_active=design_active
        ),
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
