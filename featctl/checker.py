"""Independent Product Checker: Builder-rationale-free review packs, isolated execution, and verdict validation."""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from featctl import FeatctlError
from featctl.bundle import atomic_write_json, safe_read_json, utc_now_iso
from featctl.config import RiskTier
from featctl.evidence import artifact_digest, digest
from featctl.forge import git_create_detached_worktree, git_head_sha, git_remove_worktree, run_git
from featctl.outcome import OutcomeDoc
from featctl.verify import scan_privacy

VALID_VERDICTS = {"approve", "request_changes"}
VALID_MODES = {"isolated_command", "independent_session"}
VALID_SEVERITIES = {"P0", "P1", "P2", "P3"}
VALID_CHECK_STATUSES = {"pass", "fail", "skip", "skipped", "xfail", "pending"}
_TEST_FILE_RE = re.compile(
    r"(?:^|/)(?:tests?|__tests__|spec)/|\.(?:test|spec)\.[a-z0-9]+$|_test\.py$",
    re.IGNORECASE,
)

_DOMAIN_PROBES: dict[str, tuple[str, list[str]]] = {
    "ui_web": (
        "UI, Templates & Browser Sandbox",
        [
            "HTML/attribute escaping & URL scheme blocking (`javascript:`, `vbscript:`, `data:`) plus double-escaping checks on `&` query params.",
            "CSP / iframe sandbox isolation (`allow-same-origin` absent where unintended, zero forbidden storage calls, CORS/asset fetches).",
            "Initial hydration / async load races (e.g. external theme or state set before fetch completes) and optimistic UI vs reloaded server state.",
            "Responsive layout (zero horizontal overflow on mobile 320–390px and desktop), empty/filtered states, and dark/light icon parity.",
        ],
    ),
    "data_migrations": (
        "Database, Migrations & Persistence",
        [
            "Migration sequence uniqueness, backward compatibility with existing rows (nullable defaults), and rollback safety.",
            "Atomic failure behavior: invalid or conflicting writes leave zero partial/dirty rows or orphaned blobs.",
            "Authorization/visibility predicates applied before SQL `LIMIT`/pagination/totals so inaccessible rows do not distort counts.",
        ],
    ),
    "api_auth": (
        "API, Auth, RPC & Boundaries",
        [
            "Authn/authz & token scope enforcement, cross-tenant/cross-workspace isolation, and method/route boundaries.",
            "Path traversal, percent-encoding (`%2e%2e`, malformed `%`), URL normalization (`.`/`..`), and payload/byte-size hard limits.",
            "Pagination (`limit`/`offset`/cursor) combined with concurrent mutations (create/delete/update) and conflict (409) handling.",
        ],
    ),
    "cli_scripts": (
        "CLI, Scripts & Automation",
        [
            "Non-zero exit codes on failures, symlink/path-escape guards, and deterministic idempotent re-runs.",
            "Clean teardown of child processes, temp directories, and detached worktrees even on error/timeout.",
        ],
    ),
}


def route_adversarial_probes(changed_files: list[str], outcome: OutcomeDoc) -> list[str]:
    """Select domain-specific adversarial probe categories from changed files and spec text."""
    lower_files = [f.lower() for f in changed_files]
    spec_text = " ".join([outcome.title, *outcome.outcomes, *outcome.invariants]).lower()
    domains: list[str] = []

    if any(
        f.endswith((".html", ".css", ".scss", ".jsx", ".tsx", ".vue", ".svelte"))
        or any(seg in f for seg in ("/pages/", "/templates/", "/static/", "/components/", "/views/", "usercontent"))
        for f in lower_files
    ) or any(kw in spec_text for kw in ("csp", "sandbox", "iframe", "xss", "viewport", "markdown", "modal", "dialog")):
        domains.append("ui_web")

    if any(
        f.endswith(".sql")
        or any(seg in f for seg in ("migration", "alembic", "prisma", "schema", "repository", "storage"))
        for f in lower_files
    ) or any(kw in spec_text for kw in ("migration", "d1", "postgres", "sqlite", "transaction", "sql")):
        domains.append("data_migrations")

    if any(
        any(seg in f for seg in ("/api/", "/routes", "/auth", "/mcp/", "endpoint", "controller", "handler", "webhook"))
        for f in lower_files
    ) or any(kw in spec_text for kw in ("http", "api", "mcp", "token", "404", "400", "403", "409", "pagination")):
        domains.append("api_auth")

    if any(
        any(seg in f for seg in ("cli/", "scripts/", ".github/workflows/", "bin/"))
        or f.endswith((".sh", ".mjs"))
        for f in lower_files
    ):
        domains.append("cli_scripts")

    return domains


def _is_git_ancestor(root: Path, ancestor: str, descendant: str) -> bool:
    if not ancestor or not descendant or ancestor == descendant:
        return False
    return (
        subprocess.run(
            ["git", "merge-base", "--is-ancestor", ancestor, descendant],
            cwd=root,
            capture_output=True,
            check=False,
        ).returncode
        == 0
    )


def _atomic_write_text(path: Path, text: str) -> str:
    """Atomically write UTF-8 text (rejecting symlinks) and return SHA-256 hex digest."""
    if path.is_symlink():
        raise FeatctlError(f"Refusing to overwrite symlink: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    encoded = text.encode("utf-8")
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


def review_inputs_from_snapshot(snap: dict[str, Any]) -> dict[str, str]:
    """Extract the review-binding inputs from a feature snapshot."""
    return {
        key: str(snap.get(key, ""))
        for key in ("merge_base", "outcome_sha256", "mock_path", "mock_sha256")
    }


def validate_checker_actor(actor: str, builder_actor: str, *, root: Path | None = None) -> str:
    """Validate that a Checker actor is non-empty, distinct from Builder, and secret-free."""
    cleaned = actor.strip()
    if not cleaned:
        raise FeatctlError("Checker actor must not be empty (pass --actor <checker-id>).")
    if cleaned == builder_actor:
        raise FeatctlError("Product Checker actor must be distinct from Product Builder actor.")
    if root is not None:
        hits = scan_privacy(cleaned, root=root)
        if hits:
            raise FeatctlError(f"Privacy scanner blocked checker actor (categories: {', '.join(hits)}).")
    return cleaned


def normalize_checks_run(raw: Any, fdir: Path) -> list[dict[str, str]]:
    """Validate and normalize concrete adversarial checks executed by the Checker."""
    if not isinstance(raw, list):
        raise FeatctlError("Checker 'checks_run' must be a list of check objects.")
    checks: list[dict[str, str]] = []
    for idx, item in enumerate(raw):
        if not isinstance(item, dict):
            raise FeatctlError(f"Checker check at index {idx} must be a JSON object.")
        case = item.get("case")
        status = item.get("status")
        if not isinstance(case, str) or not case.strip():
            raise FeatctlError(f"Checker check at index {idx} requires a non-empty string 'case'.")
        if not isinstance(status, str) or status.strip().lower() not in VALID_CHECK_STATUSES:
            raise FeatctlError(
                f"Checker check '{case.strip()}' has invalid status '{status}'; "
                f"expected one of {sorted(VALID_CHECK_STATUSES)}."
            )
        normalized: dict[str, str] = {
            "case": case.strip(),
            "status": status.strip().lower(),
        }
        for opt in ("inv", "observed", "command"):
            val = item.get(opt)
            if val is not None:
                if not isinstance(val, str):
                    raise FeatctlError(f"Checker check '{normalized['case']}' field '{opt}' must be a string.")
                if val.strip():
                    normalized[opt] = val.strip()
        art = item.get("artifact")
        if art is not None:
            if not isinstance(art, str) or not art.strip():
                raise FeatctlError(f"Checker check '{normalized['case']}' field 'artifact' must be a non-empty string.")
            ref = art.strip()
            normalized["artifact"] = ref
            normalized["sha256"] = artifact_digest(fdir, ref)
        checks.append(normalized)
    return checks


def normalize_findings(raw: Any) -> list[dict[str, str]]:
    """Validate and normalize structured Checker findings."""
    if not isinstance(raw, list):
        raise FeatctlError("Checker 'findings' must be a list of finding objects.")
    findings: list[dict[str, str]] = []
    for idx, item in enumerate(raw):
        if not isinstance(item, dict):
            raise FeatctlError(f"Checker finding at index {idx} must be a JSON object.")
        sev = item.get("severity")
        summary = item.get("summary")
        if not isinstance(sev, str) or sev.strip().upper() not in VALID_SEVERITIES:
            raise FeatctlError(
                f"Checker finding at index {idx} has invalid severity '{sev}'; "
                f"expected one of {sorted(VALID_SEVERITIES)}."
            )
        if not isinstance(summary, str) or not summary.strip():
            raise FeatctlError(f"Checker finding at index {idx} requires a non-empty string 'summary'.")
        normalized: dict[str, str] = {
            "severity": sev.strip().upper(),
            "summary": summary.strip(),
        }
        for opt in ("location", "invariant", "repro"):
            val = item.get(opt)
            if val is not None:
                if not isinstance(val, str):
                    raise FeatctlError(f"Checker finding at index {idx} field '{opt}' must be a string.")
                if val.strip():
                    normalized[opt] = val.strip()
        findings.append(normalized)
    return findings


def _render_checker_prompt(pack: dict[str, Any], pack_sha256: str) -> str:
    """Render a Builder-rationale-free adversarial prompt for an independent Checker."""
    lines: list[str] = [
        f"# Independent Product Checker Brief — {pack['feature_id']}: {pack['title']}",
        "",
        "You are the **Independent Product Checker**. You operate strictly separate from the Builder.",
        "This pack contains ONLY the approved spec, optional mock, committed diff, and raw artifact metadata.",
        "Builder rationale and agent summaries have been intentionally omitted.",
        "",
        "## Scope & Binding",
        f"- **Feature ID**: `{pack['feature_id']}`",
        f"- **Risk Tier**: `{pack['risk_tier']}`",
        f"- **Commit SHA**: `{pack['commit_sha']}`",
        f"- **Base Ref / Merge Base**: `{pack['base_ref']}` / `{pack['merge_base']}`",
        f"- **Pack SHA-256**: `{pack_sha256}`",
        f"- **Outcome Spec**: `{pack['outcome_path']}`",
        f"- **Committed Diff**: `{pack['diff_path']}`",
    ]
    if pack.get("mock_path"):
        lines.append(f"- **Design Mock**: `{pack['mock_path']}`")

    lines.extend(["", "## Approved Outcomes"])
    for item in pack.get("outcomes", []):
        lines.append(f"- {item}")

    lines.extend(["", "## Approved Invariants"])
    for item in pack.get("invariants", []):
        lines.append(f"- {item}")

    if pack.get("non_goals"):
        lines.extend(["", "## Non-Goals"])
        lines.extend(f"- {item}" for item in pack["non_goals"])

    if pack.get("verification_plan"):
        lines.extend(["", "## Verification Plan"])
        lines.extend(f"- {item}" for item in pack["verification_plan"])

    lines.extend(["", "## Changed Files"])
    changed = pack.get("changed_files", [])
    if changed:
        lines.extend(f"- `{path}`" for path in changed)
    else:
        lines.append("- (none)")

    if pack.get("test_files"):
        lines.extend(["", "## Changed Test Files"])
        lines.extend(f"- `{path}`" for path in pack["test_files"])

    if pack.get("visual_artifacts"):
        lines.extend(["", "## Visual Artifacts"])
        for item in pack["visual_artifacts"]:
            lines.append(f"- `{item['path']}` ({item['kind']}, {item['size_bytes']} B, sha256 `{item['sha256'][:12]}`)")

    if pack.get("diff_stat"):
        lines.extend(["", "## Diff Stat", "```text", pack["diff_stat"], "```"])

    inc = pack.get("incremental")
    if isinstance(inc, dict) and inc.get("previous_commit_sha"):
        prev_sha = str(inc["previous_commit_sha"])
        lines.extend(
            [
                "",
                "## Incremental Follow-up Round",
                f"- **Previous Reviewed Commit**: `{prev_sha}` (`{inc.get('previous_verdict', 'request_changes')}` by `{inc.get('previous_actor', 'unknown')}`)",
                f"- **Incremental Diff (`{prev_sha[:12]}..{pack['commit_sha'][:12]}`)**: `{inc['incremental_diff_path']}`",
            ]
        )
        inc_files = inc.get("incremental_changed_files", [])
        if inc_files:
            lines.append("- **Files Changed Since Last Round**: " + ", ".join(f"`{p}`" for p in inc_files))
        prior_findings = inc.get("prior_findings", [])
        if prior_findings:
            lines.extend(["", "### Prior Findings to Re-verify"])
            for idx, item in enumerate(prior_findings, start=1):
                sev = item.get("severity", "P2")
                loc = f" (`{item['location']}`)" if item.get("location") else ""
                inv = f" [{item['invariant']}]" if item.get("invariant") else ""
                lines.append(f"{idx}. **{sev}**{inv}{loc}: {item.get('summary', '')}")
                if item.get("repro"):
                    lines.append(f"   - Repro: {item['repro']}")
        lines.extend(
            [
                "",
                "Focus this follow-up audit on: (1) verifying every prior finding is fixed with a regression test, "
                "(2) auditing `checker-incremental.patch` for regressions or side effects, and "
                "(3) inspecting the full diff only where changes spill outside the cited scope.",
            ]
        )

    machine_ver = pack.get("machine_verification")
    if isinstance(machine_ver, dict) and machine_ver.get("layers"):
        lines.extend(
            [
                "",
                "## Machine Verification Snapshot (Executed by featctl on HEAD)",
                f"- **Commit Bound**: `{pack['commit_sha'][:12]}` (config sha `{str(machine_ver.get('config_sha256', ''))[:12]}`)",
            ]
        )
        for key, label in (
            ("l1_static_and_contracts", "L1 Static & Contracts"),
            ("l2_invariants_property_tests", "L2 Tests"),
            ("l3_e2e_and_mutation", "L3 E2E / Smoke"),
        ):
            info = machine_ver["layers"].get(key, {})
            if not isinstance(info, dict):
                continue
            status = info.get("status", "skipped")
            dur = f" ({info['duration_ms']}ms)" if info.get("duration_ms") else ""
            lines.append(f"- **{label}**: `{status}`{dur}")
        lines.append(
            "Avoid redundantly re-running passing full suites unless probing a suspected regression or flake."
        )

    domains = pack.get("routed_probe_domains", [])
    probe_lines = [
        "   - Universal: zero/empty/malformed inputs, exact error codes, weakened assertions, skipped tests, and Non-Goal scope drift.",
    ]
    for domain in domains:
        if domain in _DOMAIN_PROBES:
            title, bullets = _DOMAIN_PROBES[domain]
            probe_lines.append(f"   - **{title}**:")
            for bullet in bullets:
                probe_lines.append(f"     - {bullet}")

    lines.extend(
        [
            "",
            "## Adversarial Audit Protocol",
            "1. Do **NOT** edit tracked repository files or commit changes. Your role is read-only audit + adversarial verification.",
            "2. Read the approved `outcome.md` (and optional mock) and the committed diff (`checker-incremental.patch` first on follow-up rounds, plus `checker-diff.patch` as needed).",
            "3. Ask: **Which plausible wrong implementation could still pass the Builder's tests?**",
            "4. Execute concrete adversarial probes against the real implementation (not read-only LGTM), prioritizing these routed areas:",
            *probe_lines,
            "5. Emit a structured JSON verdict (write to `$FEATCTL_RESULT_PATH` if set, or record via `featctl check`):",
            "",
            "```json",
            json.dumps(
                {
                    "verdict": "approve | request_changes",
                    "actor": "checker:<your-independent-agent-id>",
                    "summary": "Concise independent assessment with concrete observations.",
                    "checks_run": [
                        {
                            "inv": "INV-01",
                            "case": "pagination_after_mutation",
                            "status": "pass",
                            "observed": "Exact command/probe observation",
                        }
                    ],
                    "findings": [
                        {
                            "severity": "P1",
                            "summary": "Short defect summary (recommended when request_changes)",
                            "location": "path/to/file.py:42",
                            "invariant": "INV-01",
                            "repro": "Minimal reproduction steps or test command",
                        }
                    ],
                },
                indent=2,
            ),
            "```",
            "",
            "To record your verdict from an independent session, run:",
            f"`featctl check {pack['feature_id']} --result-file <verdict.json> --pack-sha {pack_sha256}`",
        ]
    )
    return "\n".join(lines) + "\n"


def build_checker_pack(
    *,
    root: Path,
    fdir: Path,
    outcome: OutcomeDoc,
    base_ref: str,
    base_sha: str,
    head_sha: str,
    merge_base: str,
    risk_tier: RiskTier,
    risk_reasons: list[str],
    inputs: dict[str, str],
    changed_files: list[str],
    visual_artifacts: list[dict[str, Any]],
    prior_review: dict[str, Any] | None = None,
    since_commit: str = "",
    full_diff: bool = False,
    machine_verification: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Generate a deterministic, Builder-rationale-free review pack bound to HEAD and approved inputs."""
    diff_text = run_git(
        root, "diff", "--no-ext-diff", merge_base, head_sha, "--", ".", ":(exclude).featctl"
    )
    diff_stat = run_git(
        root, "diff", "--stat", merge_base, head_sha, "--", ".", ":(exclude).featctl"
    )

    diff_path = fdir / "checker-diff.patch"
    diff_sha256 = _atomic_write_text(diff_path, diff_text + ("\n" if diff_text and not diff_text.endswith("\n") else ""))

    incremental: dict[str, Any] | None = None
    inc_diff_rel = ""
    if not full_diff:
        prev_sha = since_commit.strip()
        prev_verdict = "manual_since"
        prev_actor = ""
        prior_findings: list[dict[str, Any]] = []
        if (
            not prev_sha
            and isinstance(prior_review, dict)
            and str(prior_review.get("verdict", "")).lower() == "request_changes"
        ):
            candidate_sha = str(prior_review.get("commit_sha", "")).strip()
            if candidate_sha and candidate_sha != head_sha:
                prev_sha = candidate_sha
                prev_verdict = "request_changes"
                prev_actor = str(prior_review.get("actor", ""))
                raw_findings = prior_review.get("findings", [])
                if isinstance(raw_findings, list):
                    prior_findings = [f for f in raw_findings if isinstance(f, dict)]
        if prev_sha:
            if not _is_git_ancestor(root, prev_sha, head_sha):
                if since_commit.strip():
                    raise FeatctlError(
                        f"--since commit '{prev_sha}' is not an ancestor of HEAD ({head_sha[:12]})."
                    )
            else:
                inc_text = run_git(
                    root, "diff", "--no-ext-diff", prev_sha, head_sha, "--", ".", ":(exclude).featctl"
                )
                inc_names_raw = run_git(
                    root, "diff", "--name-only", prev_sha, head_sha, "--", ".", ":(exclude).featctl"
                )
                inc_files = sorted(
                    line.strip()
                    for line in inc_names_raw.splitlines()
                    if line.strip() and not line.strip().startswith(".featctl/")
                )
                inc_path = fdir / "checker-incremental.patch"
                inc_sha = _atomic_write_text(
                    inc_path, inc_text + ("\n" if inc_text and not inc_text.endswith("\n") else "")
                )
                inc_diff_rel = inc_path.relative_to(root).as_posix()
                incremental = {
                    "previous_commit_sha": prev_sha,
                    "previous_verdict": prev_verdict,
                    "previous_actor": prev_actor,
                    "incremental_diff_path": inc_diff_rel,
                    "incremental_diff_sha256": inc_sha,
                    "incremental_changed_files": inc_files,
                    "prior_findings": prior_findings,
                }

    test_files = [f for f in changed_files if _TEST_FILE_RE.search(f)]
    routed_domains = route_adversarial_probes(changed_files, outcome)
    pack: dict[str, Any] = {
        "schema_version": 2,
        "feature_id": outcome.feature_id,
        "title": outcome.title,
        "risk_tier": risk_tier,
        "risk_reasons": risk_reasons,
        "commit_sha": head_sha,
        "base_ref": base_ref,
        "base_sha": base_sha,
        "merge_base": merge_base,
        "inputs": inputs,
        "outcome_path": (fdir / "outcome.md").relative_to(root).as_posix(),
        "mock_path": inputs.get("mock_path", ""),
        "outcomes": list(outcome.outcomes),
        "invariants": list(outcome.invariants),
        "invariant_items": [{"id": item.id, "text": item.text} for item in outcome.invariant_items],
        "non_goals": list(outcome.non_goals),
        "verification_plan": list(outcome.verification),
        "changed_files": changed_files,
        "test_files": test_files,
        "routed_probe_domains": routed_domains,
        "visual_artifacts": visual_artifacts,
        "diff_path": diff_path.relative_to(root).as_posix(),
        "diff_sha256": diff_sha256,
        "diff_stat": diff_stat,
        "excludes": ["builder_rationale", "agent_summary", "builder_conversation"],
    }
    if incremental is not None:
        pack["incremental"] = incremental
    if machine_verification is not None:
        pack["machine_verification"] = machine_verification

    pack_path = fdir / "checker-pack.json"
    pack_sha256 = atomic_write_json(pack_path, pack)

    prompt_path = fdir / "checker-prompt.md"
    prompt_text = _render_checker_prompt(pack, pack_sha256)
    _atomic_write_text(prompt_path, prompt_text)

    out: dict[str, Any] = {
        "pack": pack,
        "pack_path": pack_path.relative_to(root).as_posix(),
        "pack_sha256": pack_sha256,
        "diff_path": diff_path.relative_to(root).as_posix(),
        "diff_sha256": diff_sha256,
        "prompt_path": prompt_path.relative_to(root).as_posix(),
        "routed_probe_domains": routed_domains,
    }
    if inc_diff_rel:
        out["incremental_diff_path"] = inc_diff_rel
    return out


def extract_payload_str(payload: dict[str, Any], key: str, *, default: str = "") -> str:
    """Extract an optional string field from a Checker payload, rejecting null or non-string values."""
    if key not in payload:
        return default
    val = payload[key]
    if not isinstance(val, str):
        raise FeatctlError(f"Checker payload field '{key}' must be a string.")
    return val


def extract_payload_list(payload: dict[str, Any], key: str) -> list[Any]:
    """Extract an optional list field from a Checker payload, rejecting non-list values."""
    if key not in payload:
        return []
    val = payload[key]
    if not isinstance(val, list):
        raise FeatctlError(f"Checker payload field '{key}' must be a list.")
    return list(val)


def round_history_entry(existing: dict[str, Any]) -> dict[str, Any] | None:
    verdict = existing.get("verdict")
    if verdict not in VALID_VERDICTS:
        return None
    checks = existing.get("checks_run", [])
    findings = existing.get("findings", [])
    return {
        "commit_sha": str(existing.get("commit_sha", "")),
        "verdict": str(verdict),
        "actor": str(existing.get("actor", "")),
        "mode": str(existing.get("mode", "legacy_cli")),
        "checks_count": len(checks) if isinstance(checks, list) else 0,
        "findings_count": len(findings) if isinstance(findings, list) else 0,
        "reviewed_at": str(existing.get("reviewed_at", "")),
    }


def record_checker_review(
    *,
    root: Path,
    fdir: Path,
    verdict: str,
    actor: str,
    builder_actor: str,
    mode: str,
    head_sha: str,
    inputs: dict[str, str],
    pack_sha256: str,
    summary: str,
    checks_run: list[dict[str, str]],
    findings: list[dict[str, str]],
) -> dict[str, Any]:
    """Validate and atomically persist a structured Checker review, preserving prior round history."""
    clean_verdict = verdict.strip().lower()
    if clean_verdict not in VALID_VERDICTS:
        raise FeatctlError(
            f"Unsupported checker verdict '{verdict}'; expected one of {sorted(VALID_VERDICTS)}."
        )
    if mode not in VALID_MODES:
        raise FeatctlError(f"Unsupported checker mode '{mode}'; expected one of {sorted(VALID_MODES)}.")

    clean_actor = validate_checker_actor(actor, builder_actor, root=root)
    clean_summary = summary.strip()

    # Scan all textual content for secrets before writing to disk.
    scan_blob = json.dumps(
        {
            "actor": clean_actor,
            "summary": clean_summary,
            "checks_run": checks_run,
            "findings": findings,
        },
        ensure_ascii=False,
    )
    privacy_hits = scan_privacy(scan_blob, root=root)
    if privacy_hits:
        raise FeatctlError(
            f"Privacy scanner blocked checker review (categories: {', '.join(privacy_hits)})."
        )

    review_path = fdir / "checker-review.json"
    existing = safe_read_json(review_path)
    history: list[dict[str, Any]] = []
    if isinstance(existing.get("history"), list):
        history = [item for item in existing["history"] if isinstance(item, dict)]
    prior = round_history_entry(existing)
    if prior is not None:
        history.append(prior)

    review: dict[str, Any] = {
        "schema_version": 2,
        "verdict": clean_verdict,
        "mode": mode,
        "actor": clean_actor,
        "commit_sha": head_sha,
        "inputs": inputs,
        "pack_sha256": pack_sha256,
        "summary": clean_summary,
        "checks_run": checks_run,
        "findings": findings,
        "reviewed_at": utc_now_iso(),
        "history": history,
    }
    atomic_write_json(review_path, review)
    return review


def normalize_review_for_bundle(
    disk_review: dict[str, Any],
    *,
    head_sha: str,
    review_inputs: dict[str, str],
    fdir: Path | None = None,
) -> dict[str, Any]:
    """Return the active checker review if valid for HEAD and inputs, otherwise mark it stale."""
    if not disk_review:
        return {}

    stale_reasons: list[str] = []
    if disk_review.get("commit_sha") != head_sha:
        stale_reasons.append("commit_sha")
    if disk_review.get("inputs") != review_inputs:
        stale_reasons.append("inputs")
    pack_sha = str(disk_review.get("pack_sha256", ""))
    if pack_sha and fdir is not None:
        pack_path = fdir / "checker-pack.json"
        if pack_path.is_symlink():
            raise FeatctlError(f"Refusing symlink: {pack_path}")
        if not pack_path.is_file():
            stale_reasons.append("pack_missing")
        else:
            current_pack_sha = digest(pack_path)
            if current_pack_sha != pack_sha:
                stale_reasons.append("pack_sha256")

    if stale_reasons:
        findings = disk_review.get("findings", [])
        return {
            "verdict": "stale",
            "previous_verdict": str(disk_review.get("verdict", "")),
            "previous_commit_sha": str(disk_review.get("commit_sha", "")),
            "previous_actor": str(disk_review.get("actor", "")),
            "previous_mode": str(disk_review.get("mode", "")),
            "previous_findings_count": len(findings) if isinstance(findings, list) else 0,
            "stale_reasons": stale_reasons,
            "history": disk_review.get("history", []) if isinstance(disk_review.get("history"), list) else [],
        }

    return dict(disk_review)


def resolve_pack_sha(
    *,
    fdir: Path,
    head_sha: str,
    review_inputs: dict[str, str],
    expected_pack_sha: str = "",
) -> str:
    """Bind to current checker-pack.json if present (or required by --pack-sha), rejecting stale packs."""
    pack_path = fdir / "checker-pack.json"
    if not pack_path.exists() and not pack_path.is_symlink():
        if expected_pack_sha.strip():
            raise FeatctlError(
                "Missing checker-pack.json for --pack-sha. Run `featctl check <feature-id> --pack` first."
            )
        return ""
    actual_sha = digest(pack_path)
    pack = safe_read_json(pack_path)
    if pack.get("commit_sha") != head_sha or pack.get("inputs") != review_inputs:
        raise FeatctlError(
            "Stale checker-pack.json for current HEAD or approved inputs. "
            "Re-run `featctl check <feature-id> --pack` first."
        )
    if expected_pack_sha and expected_pack_sha.strip() != actual_sha:
        raise FeatctlError(
            f"Checker pack SHA mismatch (expected {expected_pack_sha.strip()[:12]}, "
            f"actual {actual_sha[:12]}). Re-run review against the current pack."
        )
    return actual_sha


def _extract_verdict_payload(result_path: Path, stdout: str) -> dict[str, Any] | None:
    if result_path.exists() or result_path.is_symlink():
        return safe_read_json(result_path)
    stripped = stdout.strip()
    if not stripped:
        return None
    # Try parsing entire stdout first (handles pretty-printed multi-line JSON cleanly).
    if stripped.startswith("{") and stripped.endswith("}"):
        try:
            parsed = json.loads(stripped)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass
    # Scan backwards from each '{' to recover a trailing single-line or multi-line JSON object after logs.
    decoder = json.JSONDecoder()
    idx = len(stripped)
    while True:
        pos = stripped.rfind("{", 0, idx)
        if pos == -1:
            return None
        try:
            parsed, end = decoder.raw_decode(stripped, pos)
            if isinstance(parsed, dict) and not stripped[end:].strip():
                return parsed
        except json.JSONDecodeError:
            pass
        idx = pos


def run_isolated_checker(
    *,
    root: Path,
    fdir: Path,
    command: str,
    timeout_sec: int,
    outcome: OutcomeDoc,
    base_ref: str,
    base_sha: str,
    head_sha: str,
    merge_base: str,
    risk_tier: RiskTier,
    risk_reasons: list[str],
    inputs: dict[str, str],
    changed_files: list[str],
    visual_artifacts: list[dict[str, Any]],
    builder_actor: str,
    actor_override: str = "",
    prior_review: dict[str, Any] | None = None,
    since_commit: str = "",
    full_diff: bool = False,
    machine_verification: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Run an isolated Checker command inside a temporary detached git worktree at HEAD."""
    if not command.strip():
        raise FeatctlError("No isolated checker command configured (set [checker].command or pass --command).")

    pack_info = build_checker_pack(
        root=root,
        fdir=fdir,
        outcome=outcome,
        base_ref=base_ref,
        base_sha=base_sha,
        head_sha=head_sha,
        merge_base=merge_base,
        risk_tier=risk_tier,
        risk_reasons=risk_reasons,
        inputs=inputs,
        changed_files=changed_files,
        visual_artifacts=visual_artifacts,
        prior_review=prior_review,
        since_commit=since_commit,
        full_diff=full_diff,
        machine_verification=machine_verification,
    )

    with tempfile.TemporaryDirectory(prefix="featctl-checker-") as tmp_dir:
        tmp_path = Path(tmp_dir).resolve()
        detached_wt = tmp_path / "worktree"
        result_path = tmp_path / "result.json"

        git_create_detached_worktree(root, commit_sha=head_sha, worktree_path=detached_wt)
        try:
            mock_abs = str((root / inputs["mock_path"]).resolve()) if inputs.get("mock_path") else ""
            env = {
                **os.environ,
                "FEATCTL_ROLE": "checker",
                "FEATCTL_FEATURE_ID": outcome.feature_id,
                "FEATCTL_COMMIT_SHA": head_sha,
                "FEATCTL_BASE_SHA": base_sha,
                "FEATCTL_MERGE_BASE": merge_base,
                "FEATCTL_PACK_PATH": str((fdir / "checker-pack.json").resolve()),
                "FEATCTL_PACK_SHA256": pack_info["pack_sha256"],
                "FEATCTL_PROMPT_PATH": str((fdir / "checker-prompt.md").resolve()),
                "FEATCTL_DIFF_PATH": str((fdir / "checker-diff.patch").resolve()),
                "FEATCTL_OUTCOME_PATH": str((fdir / "outcome.md").resolve()),
                "FEATCTL_MOCK_PATH": mock_abs,
                "FEATCTL_RESULT_PATH": str(result_path),
                "FEATCTL_WORKTREE_PATH": str(detached_wt),
            }
            try:
                proc = subprocess.run(
                    ["bash", "-lc", command],
                    cwd=detached_wt,
                    env=env,
                    capture_output=True,
                    text=True,
                    timeout=timeout_sec,
                    check=False,
                )
            except subprocess.TimeoutExpired as exc:
                raise FeatctlError(f"Isolated Checker timed out after {timeout_sec}s.") from exc

            # Enforce read-only Checker invariant on tracked repository state.
            wt_head = git_head_sha(detached_wt)
            tracked_dirty = bool(run_git(detached_wt, "diff", "--name-only")) or bool(
                run_git(detached_wt, "diff", "--cached", "--name-only")
            )
            if wt_head != head_sha or tracked_dirty:
                raise FeatctlError(
                    "Isolated Checker modified tracked repository files or HEAD; Checker must remain read-only."
                )

            payload = _extract_verdict_payload(result_path, proc.stdout)
        finally:
            try:
                git_remove_worktree(root, detached_wt)
            except FeatctlError:
                subprocess.run(["git", "worktree", "prune"], cwd=root, check=False, capture_output=True)

    if payload is None:
        tail = (proc.stderr.strip() or proc.stdout.strip())[-400:]
        raise FeatctlError(
            f"Isolated Checker did not emit a structured JSON verdict (exit {proc.returncode}): {tail or 'no output'}"
        )

    raw_verdict = extract_payload_str(payload, "verdict")
    verdict = raw_verdict.strip().lower()
    if verdict == "approve" and proc.returncode != 0:
        raise FeatctlError(
            f"Isolated Checker exited non-zero ({proc.returncode}) despite returning verdict='approve'."
        )
    if verdict not in VALID_VERDICTS and proc.returncode != 0:
        tail = (proc.stderr.strip() or proc.stdout.strip())[-400:]
        raise FeatctlError(f"Isolated Checker command failed (exit {proc.returncode}): {tail or 'no output'}")

    payload_actor = extract_payload_str(payload, "actor") if "actor" in payload else ""
    if "actor" in payload and not payload_actor.strip() and not actor_override.strip():
        raise FeatctlError("Checker payload field 'actor' must be a non-empty string.")
    actor = actor_override.strip() or payload_actor.strip() or "checker:isolated-command"
    summary = extract_payload_str(payload, "summary")
    checks_run = normalize_checks_run(extract_payload_list(payload, "checks_run"), fdir)
    findings = normalize_findings(extract_payload_list(payload, "findings"))

    review = record_checker_review(
        root=root,
        fdir=fdir,
        verdict=verdict,
        actor=actor,
        builder_actor=builder_actor,
        mode="isolated_command",
        head_sha=head_sha,
        inputs=inputs,
        pack_sha256=pack_info["pack_sha256"],
        summary=summary,
        checks_run=checks_run,
        findings=findings,
    )
    return pack_info, review
