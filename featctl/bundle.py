"""evidence-bundle.json builder, atomic I/O, and one-page Decision View renderer."""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from featctl import FeatctlError
from featctl.config import RiskTier, Settings, matches_any
from featctl.outcome import OutcomeDoc


def utc_now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def safe_read_json(path: Path) -> dict[str, Any]:
    if path.is_symlink():
        raise FeatctlError(f"Refusing to read symlinked state file: {path}")
    if not path.exists():
        return {}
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
    *,
    checker_review: dict[str, Any] | None = None,
    settings: Settings | None = None,
) -> list[str]:
    """Return a minimal list of blocking reasons preventing shipment under the active risk tier."""
    blockers: list[str] = []
    active_settings = settings or Settings()
    cfg = active_settings.checker

    for layer_key in (
        "l1_static_and_contracts",
        "l2_invariants_property_tests",
        "l3_e2e_and_mutation",
        "l4_ci_tamper_check",
    ):
        if verification.get(layer_key, {}).get("status") == "fail":
            blockers.append(f"Verification layer failed: {layer_key}")

    merge_preflight = verification.get("merge_preflight")
    if isinstance(merge_preflight, dict) and merge_preflight.get("status") == "fail":
        conflict_files = merge_preflight.get("conflict_files") or []
        if conflict_files:
            blockers.append(
                f"Merge conflict against {merge_preflight.get('target_ref', 'base')}: "
                + ", ".join(str(p) for p in conflict_files[:5])
            )
        collisions = merge_preflight.get("migration_collisions") or []
        if collisions:
            summary = ", ".join(
                f"{c.get('directory', '')}/{c.get('prefix', '')}_*" for c in collisions[:3]
            )
            blockers.append(f"Duplicate migration sequence prefix detected: {summary}")

    if verification.get("input_changes"):
        blockers.append("Verification inputs changed or dirty: " + ", ".join(verification["input_changes"]))

    smoke = preview_state.get("smoke_check")
    if isinstance(smoke, dict) and smoke.get("status") == "fail":
        blockers.append("Live Preview smoke check failed (`featctl preview <id>`).")

    # Single human approval gate: Design Approval (pre-code alignment)
    design = preview_state.get("design") or {}
    design_approved = bool(design.get("approved_outcome_sha256") and design.get("approved_at"))
    if preview_state.get("legacy_approval"):
        design_approved = True
    if design.get("design_drift"):
        blockers.append("Approved design changed. Restore the approved inputs or confirm the revised design.")
    if (risk_tier in ("tier_2", "tier_3") or bool(design)) and not design_approved:
        blockers.append(
            "Requires human Design Alignment approval (`featctl preview <id> --stage design --approve`)."
        )

    visual = verification.get("visual_evidence")
    if isinstance(visual, dict) and visual.get("status") == "missing":
        blockers.append("UI changes require screenshot or video evidence under .featctl/<id>/artifacts/.")

    if (
        risk_tier == "tier_2"
        and active_settings.verification.require_configured_for_tier2
        and verification.get("l1_static_and_contracts", {}).get("status") == "skipped"
        and verification.get("l2_invariants_property_tests", {}).get("status") == "skipped"
    ):
        blockers.append(
            "tier_2 requires configured L1 or L2 verification (`verification.require_configured_for_tier2 = true`); "
            "run `featctl init --detect`."
        )

    if risk_tier == "tier_3":
        l2_info = verification.get("l2_invariants_property_tests", {})
        if l2_info.get("status") != "pass":
            blockers.append("tier_3 requires L2 invariant/property tests to be configured and passing.")
        elif l2_info.get("scoped"):
            blockers.append("tier_3 requires full (non-scoped) L2 verification before shipping.")

    # Minimal Checker gate: block active request_changes, and enforce approval only when opted in.
    review = checker_review if isinstance(checker_review, dict) else {}
    verdict = str(review.get("verdict", "")).strip().lower()
    if verdict == "request_changes":
        blockers.append(
            "Independent Checker requested changes; fix findings and re-run `featctl check <id>`."
        )
    elif cfg.enforce and verdict != "approve":
        if verdict == "stale":
            blockers.append(
                "Independent Checker review is stale for the current commit/inputs; "
                "re-run `featctl check <id>`."
            )
        else:
            blockers.append("Requires Independent Checker approval (`featctl check <id>`).")

    return blockers


def compute_bundle_warnings(
    risk_tier: RiskTier,
    verification: dict[str, Any],
    checker_review: dict[str, Any] | None = None,
) -> list[str]:
    """Return non-blocking warnings that expose silent coverage or configuration gaps."""
    warnings: list[str] = []
    l1_s = verification.get("l1_static_and_contracts", {}).get("status")
    l2_s = verification.get("l2_invariants_property_tests", {}).get("status")
    l3_s = verification.get("l3_e2e_and_mutation", {}).get("status")
    if risk_tier in ("tier_2", "tier_3") and all(s == "skipped" for s in (l1_s, l2_s, l3_s)):
        warnings.append(
            "L1/L2/L3 verification commands are all unconfigured (skipped). "
            "Run `featctl init --detect` to populate .featctl.toml."
        )
    matrix = verification.get("invariant_matrix", {})
    if isinstance(matrix, dict) and matrix.get("total", 0) > 0 and matrix.get("covered", 0) == 0:
        warnings.append(
            "0% of declared invariants are linked to changed tests or passing Checker probes."
        )
    if risk_tier in ("tier_2", "tier_3") and not (
        isinstance(checker_review, dict) and checker_review.get("verdict") == "approve"
    ):
        warnings.append(
            "No active Independent Checker approval recorded for this commit."
        )
    return warnings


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
    flag_name = outcome.feature_flag or "none"
    rollback_cmd = (
        f"flags set {flag_name} off" if outcome.feature_flag else "Revert pull request commit"
    )
    preview_payload: dict[str, Any] = {
        "url": preview_state.get("url", ""),
        "human_approved_at": preview_state.get("human_approved_at", ""),
        "approved_by": preview_state.get("approved_by", ""),
        "smoke_check": preview_state.get("smoke_check", {"status": "skipped"}),
    }
    design = preview_state.get("design") or {}
    if design:
        preview_payload["design"] = design
    legacy_live = preview_state.get("human_approved_at") and not preview_state.get("live_only")
    if not design.get("outcome_sha256") and (design.get("approved_at") or legacy_live):
        preview_payload["legacy_approval"] = True

    blockers = evaluate_ship_gates(
        risk_tier,
        preview_payload,
        verification,
        checker_review=checker_review,
        settings=settings,
    )
    warnings = compute_bundle_warnings(risk_tier, verification, checker_review)
    bundle: dict[str, Any] = {
        "schema_version": 5,
        "verification_plan": list(outcome.verification),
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
        "preview": preview_payload,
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
        "warnings": warnings,
    }
    if risk_explanation is not None:
        bundle["risk_explanation"] = risk_explanation
    return bundle


def _cases(verification: dict[str, Any]) -> Iterator[dict[str, str]]:
    for layer in verification.values():
        if isinstance(layer, dict):
            yield from layer.get("checks", [])


def referenced_artifacts(
    verification: dict[str, Any],
    checker_review: dict[str, Any] | None = None,
) -> Iterator[tuple[str, str]]:
    for item in verification.get("visual_evidence", {}).get("items", []):
        yield item["path"], item["sha256"]
    for row in _cases(verification):
        if row.get("artifact"):
            yield row["artifact"], row["sha256"]
    if isinstance(checker_review, dict):
        checks = checker_review.get("checks_run", [])
        if isinstance(checks, list):
            for row in checks:
                if isinstance(row, dict) and row.get("artifact") and row.get("sha256"):
                    yield str(row["artifact"]), str(row["sha256"])


def _cell(value: str) -> str:
    return " ".join(value.splitlines()).replace("|", "&#124;").replace("<", "&lt;")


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
    design = preview.get("design") if isinstance(preview.get("design"), dict) else {}
    if preview.get("legacy_approval"):
        lines.append("- **Legacy approval** (v0.4, no frozen outcome)")
    if design:
        design_status = (
            f"approved by `{design.get('approved_by', '')}` at `{design['approved_at']}` "
            f"(rev {design.get('approved_revision', design.get('revision', 1))})"
            if design.get("approved_at")
            else f"pending human approval (rev {design.get('revision', 1)})"
        )
        drift_tag = ", drift=`true`" if design.get("design_drift") else ""
        mock_ref = design.get("mock_path") or "outcome.md"
        lines.append(f"- **Design Alignment**: `{mock_ref}` ({design_status}{drift_tag})")
    if preview.get("url"):
        smoke = preview.get("smoke_check", {})
        smoke_tag = f" (smoke=`{smoke.get('status')}`)" if smoke.get("status") not in (None, "skipped") else ""
        lines.append(f"- **Live Preview**: {preview['url']}{smoke_tag}")

    if bundle.get("warnings"):
        lines.extend(["", "### Warnings"])
        for w in bundle["warnings"]:
            lines.append(f"- {w}")

    if bundle.get("agent_summary"):
        lines.extend(["", "### Agent assessment", bundle["agent_summary"]])

    if design.get("decisions"):
        lines.extend(["", "### Design Decisions"])
        for dec in design["decisions"]:
            lines.append(f"- rev {dec.get('revision', '?')}: {dec.get('note', '')}")

    lines.extend(["", "### Outcomes"])
    for item in bundle.get("outcomes", []):
        lines.append(f"- {item}")

    lines.extend(["", "### Invariants"])
    for item in bundle.get("invariants", []):
        lines.append(f"- {item}")

    if bundle.get("non_goals"):
        lines.extend(["", "### Non-Goals"])
        lines.extend(f"- {item}" for item in bundle["non_goals"])

    if bundle.get("verification_plan"):
        lines.extend(["", "### Verification Plan"])
        lines.extend(f"- {item}" for item in bundle["verification_plan"])

    ver = bundle.get("verification", {})
    rows = sorted(_cases(ver), key=lambda item: item["inv"])
    if rows:
        lines.extend([
            "", "### Runner observations", "", "| INV | Case | Status | Observed | Local artifact |",
            "| --- | --- | --- | --- | --- |",
        ])
        for row in rows:
            case = " ".join(filter(None, (row["case"], row.get("state"))))
            fields = [row["inv"], case, row["status"], row.get("observed", ""), row.get("artifact", "")]
            lines.append("| " + " | ".join(_cell(value) for value in fields) + " |")
    else:
        lines.extend(["", "No case results reported. Command status alone does not establish acceptance."])

    visual = ver.get("visual_evidence", {})
    if visual.get("items") or visual.get("status") == "missing":
        lines.extend(["", "### Visual Evidence · local files", "", "File presence only. See case observations for assertions."])
        if visual.get("items"):
            lines.extend(["", "| Artifact | Kind | Size | SHA-256 |", "| :--- | :--- | :--- | :--- |"])
            for item in visual["items"]:
                lines.append(
                    f"| `{item['path']}` | `{item['kind']}` | {item['size_bytes']} B | `{item['sha256'][:12]}` |"
                )
        else:
            lines.append("- Missing screenshot or video under `.featctl/<id>/artifacts/`.")

    matrix = ver.get("invariant_matrix", {})
    if matrix.get("items"):
        lines.extend(
            [
                "",
                f"### Invariant Coverage Matrix ({matrix.get('covered', 0)}/{matrix.get('total', 0)})",
                "",
                "| ID | Covered | Test file refs | Checker probes |",
                "| :--- | :--- | :--- | :--- |",
            ]
        )
        for row in matrix["items"]:
            mark = "`yes`" if row.get("covered") else "`no`"
            files = ", ".join(f"`{f}`" for f in row.get("evidence_files", [])) or "-"
            probes = ", ".join(f"`{c}`" for c in row.get("checker_cases", [])) or "-"
            lines.append(f"| `{row['id']}` | {mark} | {files} | {probes} |")

    preflight = ver.get("merge_preflight")
    if isinstance(preflight, dict) and preflight.get("status") not in (None, "skipped"):
        lines.extend(
            [
                "",
                f"- **Merge & Migration Preflight** (`{preflight.get('target_ref', 'base')}`): `{preflight['status']}`",
            ]
        )

    lines.extend(
        [
            "",
            "### Verification Summary",
            "",
            "| Layer | Status | Details |",
            "| :--- | :--- | :--- |",
        ]
    )
    layer_labels = [
        ("l1_static_and_contracts", "L1 Static & Contracts"),
        ("l2_invariants_property_tests", "L2 Invariants & Property Tests"),
        ("l3_e2e_and_mutation", "L3 E2E & Mutation Gate"),
        ("l4_ci_tamper_check", "L4 Protected Invariants Audit"),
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
        elif info.get("protected_invariants_touched"):
            extra_parts.append(f"touched={','.join(info['protected_invariants_touched'][:3])}")
        elif "distinct_checker_actor" in info:
            extra_parts.append(f"distinct_checker_actor={info['distinct_checker_actor']}")
        lines.append(f"| {label} | `{status}` | {', '.join(extra_parts)} |")

    checker = bundle.get("checker_review")
    if isinstance(checker, dict) and checker.get("verdict"):
        verdict = str(checker.get("verdict", ""))
        lines.extend(["", "### Independent Checker Review"])
        if verdict == "stale":
            prev_verdict = checker.get("previous_verdict", "unknown")
            prev_sha = str(checker.get("previous_commit_sha", ""))[:12]
            reasons = ", ".join(checker.get("stale_reasons", [])) or "inputs changed"
            lines.append(
                f"- **Verdict**: `stale` (previous `{prev_verdict}` at `{prev_sha}`; invalidated by `{reasons}`)"
            )
        else:
            mode = checker.get("mode", "legacy_cli")
            actor = checker.get("actor", "unknown")
            c_sha = str(checker.get("commit_sha", ""))[:12]
            lines.append(
                f"- **Verdict**: `{verdict}` by `{actor}` (mode=`{mode}`, commit=`{c_sha}`)"
            )
            if checker.get("pack_sha256"):
                lines.append(f"- **Review Pack SHA-256**: `{str(checker['pack_sha256'])[:16]}`")
        history = checker.get("history", [])
        if isinstance(history, list) and history:
            summary_rounds = ", ".join(
                f"`{r.get('verdict', '?')}` @ `{str(r.get('commit_sha', ''))[:7]}` ({r.get('findings_count', 0)} findings)"
                for r in history
                if isinstance(r, dict)
            )
            if summary_rounds:
                lines.append(f"- **Prior Rounds ({len(history)})**: {summary_rounds}")
        if checker.get("summary"):
            lines.extend(["", str(checker["summary"])])
        checks_run = checker.get("checks_run", [])
        if isinstance(checks_run, list) and checks_run:
            lines.extend(
                [
                    "",
                    "| INV | Case | Status | Observed | Local artifact |",
                    "| --- | --- | --- | --- | --- |",
                ]
            )
            for row in checks_run:
                if not isinstance(row, dict):
                    continue
                fields = [
                    str(row.get("inv", "-")),
                    str(row.get("case", "")),
                    str(row.get("status", "")),
                    str(row.get("observed", "")),
                    str(row.get("artifact", "")),
                ]
                lines.append("| " + " | ".join(_cell(val) for val in fields) + " |")
        findings = checker.get("findings", [])
        if isinstance(findings, list) and findings:
            lines.extend(
                [
                    "",
                    "| Severity | Location | Invariant | Finding |",
                    "| --- | --- | --- | --- |",
                ]
            )
            for item in findings:
                if not isinstance(item, dict):
                    continue
                fields = [
                    str(item.get("severity", "")),
                    str(item.get("location", "-")),
                    str(item.get("invariant", "-")),
                    str(item.get("summary", "")),
                ]
                lines.append("| " + " | ".join(_cell(val) for val in fields) + " |")
    else:
        lines.extend(["", "### Independent Checker Review", "- **Status**: `unreviewed` (no independent Checker run recorded for this commit)"])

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
