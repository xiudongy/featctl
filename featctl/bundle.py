"""evidence-bundle.json builder, atomic I/O, and one-page Decision View renderer."""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from featctl import FeatctlError
from featctl.config import RiskTier, Settings, matches_any
from featctl.outcome import OutcomeDoc


def utc_now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def safe_read_json(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    if path.is_symlink():
        raise FeatctlError(f"Refusing to read symlinked state file: {path}")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise FeatctlError(f"Corrupt JSON file {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise FeatctlError(f"Expected JSON object in {path}.")
    return data


def atomic_write_json(path: Path, data: dict[str, Any]) -> str:
    """Atomically write JSON (rejecting symlinks) and return its SHA-256 hex digest."""
    if path.is_symlink():
        raise FeatctlError(f"Refusing to overwrite symlink: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, indent=2, ensure_ascii=False, sort_keys=False) + "\n"
    encoded = payload.encode("utf-8")
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(encoded)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, path)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    return hashlib.sha256(encoded).hexdigest()


def summarize_diff(changed_files: list[str], settings: Settings) -> dict[str, Any]:
    modules: list[str] = []
    for path in changed_files:
        parts = path.split("/")
        mod = "/".join(parts[:2]) if len(parts) > 1 else parts[0]
        if mod not in modules:
            modules.append(mod)
    schema_changed = any("migration" in f.lower() or "schema" in f.lower() for f in changed_files)
    api_changed = any(
        "openapi" in f.lower() or "/api/" in f.lower() or f.lower().startswith("api/")
        for f in changed_files
    )
    touched_lockfiles = [f for f in changed_files if matches_any(f, settings.verification.lockfiles)]
    return {
        "changed_file_count": len(changed_files),
        "intent_modules": modules[:12],
        "schema_changed": schema_changed,
        "api_changed": api_changed,
        "touched_lockfiles": touched_lockfiles,
    }


def evaluate_ship_gates(
    risk_tier: RiskTier,
    preview_state: dict[str, Any],
    verification: dict[str, Any],
    checker_review: dict[str, Any],
    builder_actor: str,
) -> list[str]:
    """Return a list of blocking reasons preventing shipment under the active risk tier."""
    blockers: list[str] = []

    for layer_key in (
        "l1_static_and_contracts",
        "l2_invariants_property_tests",
        "l3_e2e_and_mutation",
        "l4_ci_tamper_check",
    ):
        status = verification.get(layer_key, {}).get("status")
        if status == "fail":
            blockers.append(f"Verification layer failed: {layer_key}")

    smoke = preview_state.get("smoke_check")
    if isinstance(smoke, dict) and smoke.get("status") == "fail":
        blockers.append("Live Preview smoke check failed (`featctl preview <id>`).")

    if risk_tier in ("tier_2", "tier_3"):
        if not preview_state.get("human_approved_at"):
            blockers.append(
                f"{risk_tier} requires human Live Preview sign-off (`featctl preview <id> --approve`)."
            )
        verdict = checker_review.get("verdict")
        checker_actor = str(checker_review.get("actor", "")).strip()
        if verdict != "approve":
            blockers.append(
                f"{risk_tier} requires independent Product Checker approval (`featctl bundle <id> --checker-approve`)."
            )
        elif not checker_actor or checker_actor == builder_actor:
            blockers.append("Product Checker actor must be distinct from Product Builder actor.")

    if risk_tier == "tier_3":
        l2_info = verification.get("l2_invariants_property_tests", {})
        if l2_info.get("status") != "pass":
            blockers.append("tier_3 requires L2 invariant/property tests to be configured and passing.")
        elif l2_info.get("scoped"):
            blockers.append("tier_3 requires full (non-scoped) L2 verification before shipping.")

    return blockers


def build_evidence_bundle(
    *,
    outcome: OutcomeDoc,
    commit_sha: str,
    base_sha: str,
    risk_tier: RiskTier,
    risk_reasons: list[str],
    preview_state: dict[str, Any],
    changed_files: list[str],
    verification: dict[str, Any],
    checker_review: dict[str, Any],
    builder_actor: str,
    settings: Settings,
    risk_explanation: dict[str, Any] | None = None,
) -> dict[str, Any]:
    blockers = evaluate_ship_gates(
        risk_tier=risk_tier,
        preview_state=preview_state,
        verification=verification,
        checker_review=checker_review,
        builder_actor=builder_actor,
    )
    flag_name = outcome.feature_flag or "none"
    rollback_cmd = (
        f"flags set {flag_name} off" if outcome.feature_flag else "Revert pull request commit"
    )
    bundle: dict[str, Any] = {
        "schema_version": 3,
        "generated_at": utc_now_iso(),
        "feature_id": outcome.feature_id,
        "title": outcome.title,
        "commit_sha": commit_sha,
        "base_sha": base_sha,
        "builder_actor": builder_actor,
        "risk_tier": risk_tier,
        "risk_reasons": risk_reasons,
        "outcomes": list(outcome.outcomes),
        "invariants": list(outcome.invariants),
        "non_goals": list(outcome.non_goals),
        "preview": {
            "url": preview_state.get("url", ""),
            "human_approved_at": preview_state.get("human_approved_at", ""),
            "approved_by": preview_state.get("approved_by", ""),
            "smoke_check": preview_state.get("smoke_check", {"status": "skipped"}),
        },
        "diff_summary": summarize_diff(changed_files, settings),
        "verification": verification,
        "checker_review": checker_review,
        "rollout_and_monitor": {
            "feature_flag": flag_name,
            "rollout_note": outcome.rollout_line or "Standard rollout",
            "rollback_command": rollback_cmd,
        },
        "ready_to_ship": len(blockers) == 0,
        "blockers": blockers,
    }
    if risk_explanation is not None:
        bundle["risk_explanation"] = risk_explanation
    return bundle


def render_decision_markdown(bundle: dict[str, Any], evidence_sha256: str) -> str:
    """Render a deterministic one-page Pull Request Decision View (no raw untrusted logs)."""
    lines: list[str] = [
        f"## {bundle['feature_id']}: {bundle['title']}",
        "",
        f"- **Risk Tier**: `{bundle['risk_tier']}`",
        f"- **Verified Commit**: `{bundle['commit_sha'][:12]}` (base `{bundle['base_sha'][:12]}`)",
        f"- **Evidence SHA-256**: `{evidence_sha256[:16]}`",
    ]
    preview = bundle.get("preview", {})
    if preview.get("url"):
        approval = (
            f"approved by `{preview['approved_by']}` at `{preview['human_approved_at']}`"
            if preview.get("human_approved_at")
            else "pending human sign-off"
        )
        smoke = preview.get("smoke_check", {})
        smoke_tag = f", smoke=`{smoke.get('status')}`" if smoke.get("status") not in (None, "skipped") else ""
        lines.append(f"- **Live Preview**: {preview['url']} ({approval}{smoke_tag})")

    lines.extend(["", "### Outcomes"])
    for item in bundle.get("outcomes", []):
        lines.append(f"- {item}")

    lines.extend(["", "### Invariants"])
    for item in bundle.get("invariants", []):
        lines.append(f"- {item}")

    ver = bundle.get("verification", {})
    matrix = ver.get("invariant_matrix", {})
    if matrix.get("items"):
        lines.extend(
            [
                "",
                f"### Invariant Coverage Matrix ({matrix.get('covered', 0)}/{matrix.get('total', 0)})",
                "",
                "| ID | Covered | Evidence Files |",
                "| :--- | :--- | :--- |",
            ]
        )
        for row in matrix["items"]:
            mark = "`yes`" if row.get("covered") else "`no`"
            files = ", ".join(f"`{f}`" for f in row.get("evidence_files", [])) or "-"
            lines.append(f"| `{row['id']}` | {mark} | {files} |")

    lines.extend(
        [
            "",
            "### Four-Layer Verification",
            "",
            "| Layer | Status | Details |",
            "| :--- | :--- | :--- |",
        ]
    )
    layer_labels = [
        ("l1_static_and_contracts", "L1 Static & Contracts"),
        ("l2_invariants_property_tests", "L2 Invariants & Property Tests"),
        ("l3_e2e_and_mutation", "L3 E2E & Mutation Gate"),
        ("l4_ci_tamper_check", "L4 CI Tamper & Role Check"),
    ]
    for key, label in layer_labels:
        info = ver.get(key, {})
        status = info.get("status", "unknown")
        extra_parts: list[str] = []
        if status == "skipped_env" and info.get("missing_env"):
            extra_parts.append(f"missing_env={','.join(info['missing_env'])}")
        if info.get("scoped"):
            extra_parts.append("scoped=true")
        if "mutation_kill_rate" in info:
            extra_parts.append(f"mutation_kill_rate={info['mutation_kill_rate']}")
        elif "duration_ms" in info and status not in ("skipped", "skipped_env"):
            extra_parts.append(f"{info['duration_ms']}ms")
        elif "independent_checker_verified" in info:
            extra_parts.append(f"independent_checker={info['independent_checker_verified']}")
        lines.append(f"| {label} | `{status}` | {', '.join(extra_parts)} |")

    rollout = bundle.get("rollout_and_monitor", {})
    lines.extend(
        [
            "",
            "### Rollout & Rollback",
            f"- **Feature Flag**: `{rollout.get('feature_flag', 'none')}`",
            f"- **Rollback**: `{rollout.get('rollback_command', '')}`",
        ]
    )
    return "\n".join(lines) + "\n"
