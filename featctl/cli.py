"""featctl CLI: init, new, preview, check, bundle, ship, learn."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from featctl import FeatctlError, __version__
from featctl.bundle import (
    atomic_write_json,
    build_evidence_bundle,
    evaluate_ship_gates,
    referenced_artifacts,
    render_decision_markdown,
    safe_read_json,
    utc_now_iso,
)
from featctl.checker import (
    build_checker_pack,
    extract_payload_list,
    extract_payload_str,
    normalize_checks_run,
    normalize_findings,
    normalize_review_for_bundle,
    record_checker_review,
    resolve_pack_sha,
    review_inputs_from_snapshot,
    round_history_entry,
    run_isolated_checker,
    validate_checker_actor,
)
from featctl.config import DEFAULT_TOML, classify_risk, explain_risk, load_settings
from featctl.detect import render_detected_toml
from featctl.evidence import artifact_digest, design_inputs, digest, snapshot, snapshot_changes
from featctl.forge import (
    get_forge,
    git_actor,
    git_changed_files,
    git_check_merge_and_migrations,
    git_create_worktree,
    git_current_branch,
    git_head_sha,
    git_resolve_fresh_base,
    git_root,
    normalize_remote_ref,
    run_git,
    verify_remote,
)
from featctl.outcome import parse_outcome, scaffold_outcome
from featctl.verify import (
    collect_visual_evidence,
    run_machine_verification,
    run_shell_layer,
    run_verification_funnel,
    scan_privacy,
)

RUNTIME_SKILL_DIRS: dict[str, Path] = {
    "claude": Path(".claude/commands/featctl"),
    "codex": Path(".codex/prompts/featctl"),
    "antigravity": Path(".agents/workflows/featctl"),
}


def _feature_dir(root: Path, feature_id: str) -> Path:
    if "/" in feature_id or "\\" in feature_id or ".." in feature_id:
        raise FeatctlError(f"Invalid feature identifier: {feature_id}")
    return root / ".featctl" / feature_id


def _memory_path(root: Path) -> Path:
    return root / ".featctl" / "memory.md"


def _read_repo_learnings(root: Path) -> list[str]:
    path = _memory_path(root)
    if not path.exists() or path.is_symlink():
        return []
    return [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip().startswith("- ")]


def _ensure_not_inside_featctl(cwd: Path) -> None:
    # Allow running inside an isolated `.featctl/worktrees/<id>` checkout,
    # while still blocking direct execution inside `.featctl/<id>` metadata dirs.
    parts = cwd.parts
    if ".featctl" in parts:
        idx = parts.index(".featctl")
        if not (idx + 1 < len(parts) and parts[idx + 1] == "worktrees"):
            raise FeatctlError("Run featctl from the repository root (or a featctl worktree), not inside .featctl/ metadata.")


def _install_skill(root: Path, runtime: str) -> str:
    target = root / RUNTIME_SKILL_DIRS[runtime]
    source = Path(__file__).resolve().parent / "skill"
    target.mkdir(parents=True, exist_ok=True)
    for rel in (
        Path("SKILL.md"),
        Path("roles/designer.md"),
        Path("roles/builder.md"),
        Path("roles/checker.md"),
        Path("references/verification.md"),
    ):
        src_file = source / rel
        if src_file.exists():
            dst_file = target / rel
            dst_file.parent.mkdir(parents=True, exist_ok=True)
            dst_file.write_text(src_file.read_text(encoding="utf-8"), encoding="utf-8")
    return str(target.relative_to(root))


def _parse_env_pairs(pairs: list[str]) -> dict[str, str]:
    parsed: dict[str, str] = {}
    for item in pairs:
        if "=" not in item:
            raise FeatctlError(f"Invalid --env value '{item}'; expected KEY=VALUE.")
        k, v = item.split("=", 1)
        key = k.strip()
        if not key:
            raise FeatctlError(f"Invalid --env value '{item}'; key must not be empty.")
        parsed[key] = v
    return parsed


def _update_design_stage(
    root: Path,
    fdir: Path,
    state: dict[str, Any],
    args: argparse.Namespace,
) -> dict[str, Any]:
    design: dict[str, Any] = state.get("design") or {}
    mock = design.get("mock_path", "") if args.mock is None else args.mock
    if args.mock is None and "mock_path" not in design and (fdir / "design-mock.html").is_file():
        mock = str((fdir / "design-mock.html").relative_to(root))
    if mock and (root / mock).is_relative_to(root):
        mock = (root / mock).relative_to(root).as_posix()
    inputs = design_inputs(root, fdir, mock)
    if mock and not inputs["mock_sha256"]:
        raise FeatctlError(f"Design mock not found: {mock}")
    revision = int(design.get("revision", 0))
    if any(design.get(k) != v for k, v in inputs.items()):
        revision += 1

    now = utc_now_iso()
    design.update(inputs, revision=revision, updated_at=now)
    if args.url:
        design["url"] = args.url

    if args.note.strip():
        decisions = list(design.get("decisions", []))
        decisions.append({"revision": revision, "note": args.note.strip(), "updated_at": now})
        design["decisions"] = decisions

    if args.approve:
        design["approved_at"] = now
        design["approved_by"] = args.approver or f"human:{git_actor(root).split(':', 1)[-1]}"
        design["approved_revision"] = revision
        design.update({f"approved_{key}": value for key, value in inputs.items()})

    state["design"] = design
    return state


def cmd_init(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    cfg_path = root / ".featctl.toml"
    created_cfg = False
    detected: dict[str, Any] | None = None
    if not cfg_path.exists() or args.force:
        if args.detect:
            rendered, detected = render_detected_toml(
                root, provider=args.forge, enforce_checker=args.enforce_checker
            )
            cfg_path.write_text(rendered, encoding="utf-8")
        else:
            rendered = DEFAULT_TOML.format(provider=args.forge)
            if args.enforce_checker:
                rendered = rendered.replace("enforce = false", "enforce = true", 1)
            cfg_path.write_text(rendered, encoding="utf-8")
        created_cfg = True

    gitignore = root / ".gitignore"
    existing = gitignore.read_text(encoding="utf-8") if gitignore.exists() else ""
    if ".featctl/" not in existing.splitlines():
        sep = "" if (not existing or existing.endswith("\n")) else "\n"
        gitignore.write_text(f"{existing}{sep}.featctl/\n", encoding="utf-8")

    installed_skill = ""
    if args.runtime:
        installed_skill = _install_skill(root, args.runtime)

    out: dict[str, Any] = {
        "command": "init",
        "config_path": str(cfg_path.relative_to(root)),
        "config_written": created_cfg,
        "forge": args.forge,
        "skill_installed": installed_skill or None,
    }
    if detected is not None:
        out["detected"] = detected
    return out


def cmd_new(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    settings = load_settings(root)
    base_ref = args.base or settings.forge.base_branch
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", args.feature_id).strip("-").lower() or "feature"
    branch_name = args.branch or f"feat/{slug}"

    target_root = root
    worktree_created = ""
    base_resolution: dict[str, Any] | None = None
    setup_result: dict[str, Any] | None = None
    if args.worktree:
        wt_path = root / ".featctl" / "worktrees" / args.feature_id
        should_fetch = settings.worktree.fetch_base and not args.no_fetch
        resolved_base, base_resolution = git_resolve_fresh_base(root, base_ref, fetch=should_fetch)
        existed = wt_path.exists()
        git_create_worktree(root, branch_name=branch_name, worktree_path=wt_path, base_ref=resolved_base)
        target_root = wt_path
        worktree_created = str(wt_path)
        if not existed and settings.worktree.setup_command.strip():
            proc = subprocess.run(
                ["bash", "-lc", settings.worktree.setup_command],
                cwd=wt_path,
                env={**os.environ, "CI": "1", "FEATCTL_FEATURE_ID": args.feature_id},
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=settings.worktree.setup_timeout_sec,
                check=False,
            )
            if proc.returncode != 0:
                tail = (proc.stderr.strip() or proc.stdout.strip())[-400:]
                raise FeatctlError(
                    f"worktree.setup_command failed (exit {proc.returncode}): {tail or 'no output'}"
                )
            setup_result = {"status": "pass", "exit_code": 0}

    fdir = _feature_dir(target_root, args.feature_id)
    outcome_path = fdir / "outcome.md"
    scaffold_outcome(
        outcome_path,
        args.feature_id,
        title=args.title or f"Feature {args.feature_id}",
        tier=args.tier,
        flag=args.flag,
    )
    outcome = parse_outcome(outcome_path, expected_id=args.feature_id)
    learnings = _read_repo_learnings(root)

    out: dict[str, Any] = {
        "command": "new",
        "feature_id": outcome.feature_id,
        "declared_tier": outcome.declared_tier,
        "feature_flag": outcome.feature_flag,
        "outcome_path": str(outcome_path.relative_to(target_root)),
        "worktree_path": worktree_created or None,
        "branch": branch_name if args.worktree else git_current_branch(root),
        "repo_learnings": learnings,
    }
    if base_resolution is not None:
        out["base_resolution"] = base_resolution
    if setup_result is not None:
        out["worktree_setup"] = setup_result
    return out


def cmd_preview(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    settings = load_settings(root)
    fdir = _feature_dir(root, args.feature_id)
    outcome_path = fdir / "outcome.md"
    if not outcome_path.exists():
        scaffold_outcome(outcome_path, args.feature_id, title=args.title or f"Feature {args.feature_id}")

    outcome = parse_outcome(outcome_path, expected_id=args.feature_id)
    preview_file = fdir / "preview.json"
    state = safe_read_json(preview_file)

    stage = args.stage or ("design" if (args.mock is not None or args.note) else "live")
    if stage == "design":
        _update_design_stage(root, fdir, state, args)
        state["commit_sha"] = git_head_sha(root)
        state["updated_at"] = utc_now_iso()
        if outcome.feature_flag:
            state["feature_flag"] = outcome.feature_flag
        atomic_write_json(preview_file, state)
        return {
            "command": "preview",
            "stage": "design",
            "feature_id": outcome.feature_id,
            "outcome_path": str(outcome_path.relative_to(root)),
            "declared_tier": outcome.declared_tier,
            "preview": state,
        }

    preview_env: dict[str, str] = dict(settings.preview.env)
    if outcome.feature_flag:
        preview_env[outcome.feature_flag] = "1"
        preview_env["FEATCTL_FEATURE_FLAG"] = outcome.feature_flag
    preview_env["FEATCTL_FEATURE_ID"] = outcome.feature_id
    preview_env.update(_parse_env_pairs(args.env))

    url = args.url or state.get("url") or settings.preview.url_pattern.format(id=args.feature_id.lower())
    if settings.preview.up_command and not args.approve and not args.url:
        proc_env = {**os.environ, **preview_env, "FEATCTL_PREVIEW_URL": url}
        proc = subprocess.run(
            ["bash", "-lc", settings.preview.up_command],
            cwd=root,
            env=proc_env,
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise FeatctlError(f"Preview command failed: {proc.stderr.strip() or proc.stdout.strip()}")
        last = proc.stdout.strip().splitlines()[-1].strip() if proc.stdout.strip() else ""
        if last.startswith("http://") or last.startswith("https://"):
            url = last

    smoke_cmd = args.smoke_command or settings.preview.smoke_command
    if smoke_cmd and not args.approve:
        smoke_env = {**preview_env, "FEATCTL_PREVIEW_URL": url}
        smoke_res = run_shell_layer(smoke_cmd, root, extra_env=smoke_env)
        state["smoke_check"] = smoke_res.payload()
        if smoke_res.status == "fail":
            atomic_write_json(preview_file, state)
            raise FeatctlError(
                f"Live Preview smoke check failed (exit {smoke_res.exit_code}): "
                f"{smoke_res.details.get('stderr_tail', 'no output')}"
            )

    head = git_head_sha(root)
    state["url"] = url
    state["commit_sha"] = head
    state["updated_at"] = utc_now_iso()
    if outcome.feature_flag:
        state["feature_flag"] = outcome.feature_flag

    if args.approve:
        state["live_only"] = True
        state["human_approved_at"] = utc_now_iso()
        state["approved_by"] = args.approver or f"human:{git_actor(root).split(':', 1)[-1]}"

    atomic_write_json(preview_file, state)
    return {
        "command": "preview",
        "stage": "live",
        "feature_id": outcome.feature_id,
        "outcome_path": str(outcome_path.relative_to(root)),
        "declared_tier": outcome.declared_tier,
        "preview": state,
    }


def _parse_json_items(raw_items: list[str], flag_name: str) -> list[dict[str, Any]]:
    parsed: list[dict[str, Any]] = []
    for raw in raw_items:
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise FeatctlError(f"Invalid JSON passed to {flag_name}: {exc}") from exc
        if not isinstance(obj, dict):
            raise FeatctlError(f"{flag_name} expects a JSON object.")
        parsed.append(obj)
    return parsed


def cmd_check(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    settings = load_settings(root)
    fdir = _feature_dir(root, args.feature_id)
    outcome = parse_outcome(fdir / "outcome.md", expected_id=args.feature_id)

    base_ref = args.base or settings.forge.base_branch
    base_sha = run_git(root, "rev-parse", base_ref)
    preview_state = safe_read_json(fdir / "preview.json")
    design = preview_state.get("design", {})
    mock = design.get("mock_path", "")
    snap = snapshot(root, fdir, base_ref, mock)
    if snap["worktree_dirty"]:
        raise FeatctlError(
            "Working tree is dirty. Commit changes before running `featctl check` so Checker audits HEAD."
        )

    head_sha = snap["head"]
    merge_base = snap["merge_base"]
    review_inputs = review_inputs_from_snapshot(snap)
    changed = git_changed_files(root, base_ref, include_working_tree=False)
    risk_tier, risk_reasons = classify_risk(changed, settings.risk_rules, outcome.declared_tier)
    visual = collect_visual_evidence(fdir, changed, settings.verification, design_active=bool(mock))
    builder_actor = git_actor(root)

    has_session_verdict = bool(args.verdict or args.result_file)
    explicit_command = args.command.strip()
    prior_review = safe_read_json(fdir / "checker-review.json")

    if args.pack and (has_session_verdict or explicit_command):
        raise FeatctlError("Do not combine --pack with --verdict, --result-file, or --command.")
    if has_session_verdict and explicit_command:
        raise FeatctlError("Do not combine --command with --verdict or --result-file.")

    machine_verification: dict[str, Any] | None = None
    if (
        (args.pack or explicit_command or settings.checker.command.strip())
        and not has_session_verdict
        and (args.verify or settings.checker.run_verification)
    ):
        layers = run_machine_verification(
            root, settings.verification, changed, risk_tier, fdir=fdir
        )
        machine_verification = {
            "commit_sha": head_sha,
            "config_sha256": snap["config_sha256"],
            "layers": layers,
        }

    if args.pack:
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
            inputs=review_inputs,
            changed_files=changed,
            visual_artifacts=visual["items"],
            prior_review=prior_review,
            since_commit=args.since,
            full_diff=args.full,
            machine_verification=machine_verification,
        )
        out_pack: dict[str, Any] = {
            "command": "check",
            "mode": "pack",
            "feature_id": outcome.feature_id,
            "commit_sha": head_sha,
            "risk_tier": risk_tier,
            "pack_path": pack_info["pack_path"],
            "pack_sha256": pack_info["pack_sha256"],
            "diff_path": pack_info["diff_path"],
            "prompt_path": pack_info["prompt_path"],
            "routed_probe_domains": pack_info["routed_probe_domains"],
        }
        if pack_info.get("incremental_diff_path"):
            out_pack["incremental_diff_path"] = pack_info["incremental_diff_path"]
        if machine_verification is not None:
            out_pack["machine_verification"] = machine_verification
        return out_pack

    if has_session_verdict:
        pack_sha = resolve_pack_sha(
            fdir=fdir,
            head_sha=head_sha,
            review_inputs=review_inputs,
            expected_pack_sha=args.pack_sha,
        )
        payload: dict[str, Any] = {}
        if args.result_file:
            res_path = Path(args.result_file)
            if not res_path.is_absolute():
                res_path = root / res_path
            if res_path.is_symlink():
                raise FeatctlError(f"Refusing to read symlinked state file: {res_path}")
            if not res_path.exists():
                raise FeatctlError(f"Checker result file not found: {args.result_file}")
            payload = safe_read_json(res_path)

        verdict = args.verdict or extract_payload_str(payload, "verdict")
        actor = args.actor or extract_payload_str(payload, "actor")
        summary = args.summary if args.summary else extract_payload_str(payload, "summary")
        raw_checks = extract_payload_list(payload, "checks_run")
        raw_findings = extract_payload_list(payload, "findings")
        if args.check:
            raw_checks.extend(_parse_json_items(args.check, "--check"))
        if args.finding:
            raw_findings.extend(_parse_json_items(args.finding, "--finding"))

        checks_run = normalize_checks_run(raw_checks, fdir)
        findings = normalize_findings(raw_findings)
        review = record_checker_review(
            root=root,
            fdir=fdir,
            verdict=verdict,
            actor=actor,
            builder_actor=builder_actor,
            mode="independent_session",
            head_sha=head_sha,
            inputs=review_inputs,
            pack_sha256=pack_sha,
            summary=summary,
            checks_run=checks_run,
            findings=findings,
        )
        return {
            "command": "check",
            "mode": "independent_session",
            "feature_id": outcome.feature_id,
            "review_path": str((fdir / "checker-review.json").relative_to(root)),
            "pack_sha256": pack_sha,
            "review": review,
        }

    command = explicit_command or settings.checker.command
    if command.strip():
        timeout_sec = args.timeout if args.timeout is not None else settings.checker.timeout_sec
        if timeout_sec < 1:
            raise FeatctlError("--timeout must be a positive integer.")
        pack_info, review = run_isolated_checker(
            root=root,
            fdir=fdir,
            command=command,
            timeout_sec=timeout_sec,
            outcome=outcome,
            base_ref=base_ref,
            base_sha=base_sha,
            head_sha=head_sha,
            merge_base=merge_base,
            risk_tier=risk_tier,
            risk_reasons=risk_reasons,
            inputs=review_inputs,
            changed_files=changed,
            visual_artifacts=visual["items"],
            builder_actor=builder_actor,
            actor_override=args.actor,
            prior_review=prior_review,
            since_commit=args.since,
            full_diff=args.full,
            machine_verification=machine_verification,
        )
        return {
            "command": "check",
            "mode": "isolated_command",
            "feature_id": outcome.feature_id,
            "pack_path": pack_info["pack_path"],
            "pack_sha256": pack_info["pack_sha256"],
            "prompt_path": pack_info["prompt_path"],
            "review_path": str((fdir / "checker-review.json").relative_to(root)),
            "review": review,
        }

    raise FeatctlError(
        "No checker action specified. Pass `--pack` to build a Builder-rationale-free review pack, "
        "`--verdict` / `--result-file` to record an independent review, or configure `[checker].command` / `--command`."
    )


def cmd_bundle(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    settings = load_settings(root)
    fdir = _feature_dir(root, args.feature_id)
    outcome = parse_outcome(fdir / "outcome.md", expected_id=args.feature_id)

    base_ref = args.base or settings.forge.base_branch
    base_sha = run_git(root, "rev-parse", base_ref)
    preview_state = safe_read_json(fdir / "preview.json")
    design = preview_state.get("design", {})
    mock = design.get("mock_path", "")
    before = snapshot(root, fdir, base_ref, mock)
    head_sha = before["head"]
    changed = git_changed_files(root, base_ref, include_working_tree=not args.committed_only)

    risk_tier, risk_reasons = classify_risk(changed, settings.risk_rules, outcome.declared_tier)
    risk_explanation = explain_risk(changed, settings.risk_rules, outcome.declared_tier)
    builder_actor = git_actor(root)

    review_path = fdir / "checker-review.json"
    review_inputs = review_inputs_from_snapshot(before)
    disk_review = safe_read_json(review_path)
    if args.checker_approve:
        actor = (args.checker or "").strip()
        if not actor:
            raise FeatctlError("--checker-approve requires --checker <actor-id>.")
        actor = validate_checker_actor(actor, builder_actor, root=root)
        history: list[dict[str, Any]] = []
        if isinstance(disk_review.get("history"), list):
            history = [item for item in disk_review["history"] if isinstance(item, dict)]
        prior = round_history_entry(disk_review)
        if prior is not None:
            history.append(prior)
        checker_review: dict[str, Any] = {
            "schema_version": 2,
            "actor": actor,
            "mode": "legacy_cli",
            "verdict": "approve",
            "inputs": review_inputs,
            "commit_sha": head_sha,
            "notes": args.notes or "",
            "checks_run": [],
            "findings": [],
            "reviewed_at": utc_now_iso(),
            "history": history,
        }
        atomic_write_json(review_path, checker_review)
        before["checker_review_sha256"] = digest(review_path)
    else:
        checker_review = normalize_review_for_bundle(
            disk_review,
            head_sha=head_sha,
            review_inputs=review_inputs,
            fdir=fdir,
        )

    if design.get("approved_outcome_sha256"):
        design["design_drift"] = any(
            before[key] != design.get(f"approved_{key}")
            for key in ("outcome_sha256", "mock_path", "mock_sha256")
        )

    checker_actor = str(checker_review.get("actor", "")) if checker_review.get("verdict") == "approve" else ""

    precomputed_layers: dict[str, Any] | None = None
    if args.reuse_pack_verification and not args.scoped and not before["worktree_dirty"]:
        pack_obj = safe_read_json(fdir / "checker-pack.json")
        mv = pack_obj.get("machine_verification")
        if (
            isinstance(mv, dict)
            and pack_obj.get("commit_sha") == head_sha
            and mv.get("commit_sha") == head_sha
            and mv.get("config_sha256") == before["config_sha256"]
            and isinstance(mv.get("layers"), dict)
        ):
            precomputed_layers = mv["layers"]

    verification = run_verification_funnel(
        root=root,
        cfg=settings.verification,
        changed_files=changed,
        risk_tier=risk_tier,
        builder_actor=builder_actor,
        checker_actor=checker_actor,
        scoped=args.scoped,
        invariant_items=outcome.invariant_items,
        fdir=fdir,
        design_active=bool(mock),
        checker_review=checker_review,
        precomputed_layers=precomputed_layers,
    )
    verification["merge_preflight"] = git_check_merge_and_migrations(
        root,
        base_ref=base_ref,
        head_sha=head_sha,
        changed_files=changed,
        migration_paths=settings.verification.migration_paths,
    )

    after = snapshot(root, fdir, base_ref, mock)
    verification["snapshot"] = before
    verification["input_changes"] = snapshot_changes(before, after)
    bundle = build_evidence_bundle(
        outcome=outcome,
        commit_sha=head_sha,
        base_sha=base_sha,
        risk_tier=risk_tier,
        risk_reasons=risk_reasons,
        preview_state=preview_state,
        changed_files=changed,
        verification=verification,
        checker_review=checker_review,
        builder_actor=builder_actor,
        settings=settings,
        risk_explanation=risk_explanation,
    )

    if args.summary:
        bundle["agent_summary"] = args.summary
    bundle_path = fdir / "evidence-bundle.json"
    bundle_digest = atomic_write_json(bundle_path, bundle)
    out: dict[str, Any] = {
        "command": "bundle",
        "feature_id": outcome.feature_id,
        "bundle_path": str(bundle_path.relative_to(root)),
        "evidence_sha256": bundle_digest,
        "risk_tier": risk_tier,
        "checker_verdict": checker_review.get("verdict", "missing"),
        "invariant_coverage": verification.get("invariant_matrix", {}),
        "visual_evidence": verification.get("visual_evidence", {}),
        "merge_preflight": verification.get("merge_preflight", {}),
        "ready_to_ship": bundle["ready_to_ship"],
        "blockers": bundle["blockers"],
        "warnings": bundle.get("warnings", []),
    }
    if args.explain:
        out["risk_explanation"] = risk_explanation
    return out


def cmd_ship(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    settings = load_settings(root)
    fdir = _feature_dir(root, args.feature_id)
    bundle_path = fdir / "evidence-bundle.json"
    if not bundle_path.exists():
        raise FeatctlError(f"Missing {bundle_path}; run `featctl bundle {args.feature_id}` first.")

    bundle = safe_read_json(bundle_path)
    base = args.base or settings.forge.base_branch
    verification = bundle.get("verification", {})
    before = verification.get("snapshot") or {}
    if (
        bundle.get("schema_version") != 5
        or "mock_path" not in before
        or bundle.get("feature_id") != args.feature_id
    ):
        raise FeatctlError(f"Missing current snapshot. Re-run `featctl bundle {args.feature_id}`.")
    current = snapshot(root, fdir, base, before["mock_path"])
    changes = snapshot_changes(before, current)
    if changes or bundle.get("commit_sha") != current["head"]:
        reason = ", ".join(changes) or "HEAD"
        raise FeatctlError(f"Stale evidence bundle ({reason}). Re-run `featctl bundle {args.feature_id}`.")

    disk_review = safe_read_json(fdir / "checker-review.json")
    active_review = normalize_review_for_bundle(
        disk_review,
        head_sha=current["head"],
        review_inputs=review_inputs_from_snapshot(current),
        fdir=fdir,
    )
    ship_changed = git_changed_files(root, base, include_working_tree=False)
    live_preflight = git_check_merge_and_migrations(
        root,
        base_ref=base,
        head_sha=current["head"],
        changed_files=ship_changed,
        migration_paths=settings.verification.migration_paths,
    )
    live_verification = {**verification, "merge_preflight": live_preflight}
    blockers = evaluate_ship_gates(
        bundle["risk_tier"],
        bundle["preview"],
        live_verification,
        checker_review=active_review,
        settings=settings,
    )
    if blockers:
        raise FeatctlError(f"Cannot ship {args.feature_id}: {'; '.join(blockers)}")
    for ref, sha in referenced_artifacts(verification, active_review):
        if artifact_digest(fdir, ref) != sha:
            raise FeatctlError(f"Changed artifact: {ref}. Re-run bundle.")

    raw_bytes = bundle_path.read_bytes()
    evidence_sha256 = hashlib.sha256(raw_bytes).hexdigest()
    body = render_decision_markdown(bundle, evidence_sha256)

    privacy_hits = scan_privacy(body, root=root)
    if privacy_hits:
        raise FeatctlError(f"Privacy scanner blocked outbound publish (categories: {', '.join(privacy_hits)}).")

    title = f"[{bundle['feature_id']}] {bundle['title']}"
    branch = git_current_branch(root)
    if branch == base or normalize_remote_ref(branch) == normalize_remote_ref(base):
        raise FeatctlError(f"Refusing to ship from base branch '{base}'; create a feature branch first.")

    if args.dry_run:
        return {
            "command": "ship",
            "dry_run": True,
            "branch": branch,
            "base": base,
            "title": title,
            "evidence_sha256": evidence_sha256,
            "body": body,
        }

    if settings.forge.provider != "local":
        verify_remote(root, branch, base, current["head"], current["merge_base"])
    forge = get_forge(settings.forge.provider, root, fdir)
    result = forge.upsert_draft_pull_request(branch=branch, base=base, title=title, body=body)
    return {
        "command": "ship",
        "dry_run": False,
        "provider": settings.forge.provider,
        "evidence_sha256": evidence_sha256,
        "pull_request": result,
    }


def cmd_learn(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    path = _memory_path(root)
    if args.list and not args.note:
        return {
            "command": "learn",
            "memory_path": str(path.relative_to(root)),
            "entries": _read_repo_learnings(root),
        }

    notes = [n.strip() for n in args.note if n.strip()]
    if not notes:
        raise FeatctlError("Provide at least one --note '<learning>' or pass --list.")

    for note in notes:
        hits = scan_privacy(note, root=root)
        if hits:
            raise FeatctlError(f"Privacy scanner blocked learning note (categories: {', '.join(hits)}).")

    path.parent.mkdir(parents=True, exist_ok=True)
    existing_text = path.read_text(encoding="utf-8") if path.exists() else "# featctl Repository Learnings\n\n"
    existing_lines = set(existing_text.splitlines())
    day = utc_now_iso()[:10]
    added: list[str] = []
    for note in notes:
        entry = f"- [{day}] [{args.feature_id}] [{args.category}] {note}"
        if entry not in existing_lines:
            added.append(entry)
            existing_lines.add(entry)

    if added:
        sep = "" if existing_text.endswith("\n") else "\n"
        path.write_text(f"{existing_text}{sep}" + "\n".join(added) + "\n", encoding="utf-8")

    return {
        "command": "learn",
        "feature_id": args.feature_id,
        "memory_path": str(path.relative_to(root)),
        "added": added,
        "total_entries": len(_read_repo_learnings(root)),
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="featctl", description="Verification-First Feature Delivery Harness")
    parser.add_argument("--version", action="version", version=f"featctl {__version__}")
    sub = parser.add_subparsers(dest="subcommand", required=True)

    p_init = sub.add_parser("init", help="Initialize .featctl.toml and optional agent Skill Pack")
    p_init.add_argument("--runtime", choices=sorted(RUNTIME_SKILL_DIRS), default="")
    p_init.add_argument("--forge", choices=["github", "gitlab", "local"], default="github")
    p_init.add_argument("--detect", action="store_true", help="Auto-detect repository verification scripts and migration paths")
    p_init.add_argument("--enforce-checker", action="store_true", help="Set [checker].enforce = true in generated .featctl.toml")
    p_init.add_argument("--force", action="store_true")

    p_new = sub.add_parser("new", help="Scaffold outcome.md and optionally create an isolated git worktree")
    p_new.add_argument("feature_id")
    p_new.add_argument("--title", default="")
    p_new.add_argument("--tier", type=int, choices=[1, 2, 3], default=1)
    p_new.add_argument("--flag", default="")
    p_new.add_argument("--worktree", action="store_true", help="Create isolated git worktree under .featctl/worktrees/<id>")
    p_new.add_argument("--base", default="")
    p_new.add_argument("--branch", default="")
    p_new.add_argument("--no-fetch", action="store_true", help="Skip fetching origin/<base> before creating worktree")

    p_prev = sub.add_parser("preview", help="Record design with optional Mock or run Live Preview")
    p_prev.add_argument("feature_id")
    p_prev.add_argument("--stage", choices=["design", "live"], default="", help="Preview stage (design or live)")
    p_prev.add_argument("--mock", help="Optional design mock path (empty string clears the current mock)")
    p_prev.add_argument("--note", default="", help="Design iteration decision note (implies --stage design)")
    p_prev.add_argument("--title", default="")
    p_prev.add_argument("--url", default="")
    p_prev.add_argument("--env", action="append", default=[], help="Extra KEY=VALUE env vars for preview/smoke commands")
    p_prev.add_argument("--smoke-command", default="", help="Override preview.smoke_command healthcheck")
    p_prev.add_argument("--approve", action="store_true", help="Lock approval after explicit human confirmation")
    p_prev.add_argument("--approver", default="")

    p_chk = sub.add_parser(
        "check",
        help="Build a Builder-rationale-free review pack, run an isolated Checker, or record an independent verdict",
    )
    p_chk.add_argument("feature_id")
    p_chk.add_argument("--base", default="")
    p_chk.add_argument("--pack", action="store_true", help="Emit checker-pack.json, checker-diff.patch, and checker-prompt.md")
    p_chk.add_argument("--since", default="", help="Emit incremental diff since this ancestor commit alongside the full diff")
    p_chk.add_argument("--full", action="store_true", help="Force full diff review pack even when a prior request_changes exists")
    p_chk.add_argument("--verify", action="store_true", help="Run configured L1/L2/L3 verification and embed commit-bound results in checker-pack.json")
    p_chk.add_argument("--command", default="", help="Run an isolated Checker command in a temporary detached worktree at HEAD")
    p_chk.add_argument("--timeout", type=int, default=None, help="Timeout in seconds for isolated Checker command")
    p_chk.add_argument("--verdict", choices=["approve", "request_changes"], default="", help="Record independent session verdict")
    p_chk.add_argument("--actor", default="", help="Independent Checker actor identifier (must differ from Builder)")
    p_chk.add_argument("--summary", default="", help="Concise independent review assessment")
    p_chk.add_argument("--check", action="append", default=[], help="JSON object describing an executed adversarial check (repeatable)")
    p_chk.add_argument("--finding", action="append", default=[], help="JSON object describing a structured finding (repeatable)")
    p_chk.add_argument("--result-file", default="", help="Path to JSON verdict file emitted by an independent Checker")
    p_chk.add_argument("--pack-sha", default="", help="Expected SHA-256 of checker-pack.json to prevent stale recording")

    p_bun = sub.add_parser("bundle", help="Run verification layers, collect visual evidence, and emit evidence-bundle.json")
    p_bun.add_argument("feature_id")
    p_bun.add_argument("--base", default="")
    p_bun.add_argument("--scoped", action="store_true", help="Use verification.scoped_test_map for fast L2 inner loop")
    p_bun.add_argument("--reuse-pack-verification", action="store_true", help="Reuse commit-bound L1/L2/L3 results already executed in checker-pack.json")
    p_bun.add_argument("--explain", action="store_true", help="Print detailed risk-rule matching explanation")
    p_bun.add_argument("--committed-only", action="store_true", help="Only inspect committed diff (ignore working tree)")
    p_bun.add_argument("--checker-approve", action="store_true")
    p_bun.add_argument("--checker", default="")
    p_bun.add_argument("--notes", default="")
    p_bun.add_argument("--summary", default="", help="Agent observations, report links and remaining gaps")

    p_ship = sub.add_parser("ship", help="Publish Draft Pull Request after verifying minimal ship gates")
    p_ship.add_argument("feature_id")
    p_ship.add_argument("--base", default="")
    p_ship.add_argument("--dry-run", action="store_true")

    p_learn = sub.add_parser("learn", help="Record verified repo gotchas into .featctl/memory.md")
    p_learn.add_argument("feature_id", nargs="?", default="REPO")
    p_learn.add_argument("--note", action="append", default=[], help="Concise verified learning (repeatable)")
    p_learn.add_argument("--category", choices=["gotcha", "invariant", "testing", "architecture"], default="gotcha")
    p_learn.add_argument("--list", action="store_true", help="List recorded repository learnings")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        cwd = Path.cwd().resolve()
        _ensure_not_inside_featctl(cwd)
        root = git_root(cwd)
        handlers = {
            "init": cmd_init,
            "new": cmd_new,
            "preview": cmd_preview,
            "check": cmd_check,
            "bundle": cmd_bundle,
            "ship": cmd_ship,
            "learn": cmd_learn,
        }
        payload = handlers[args.subcommand](args, root)
        print(json.dumps(payload, indent=2, ensure_ascii=False))
        return 0
    except KeyboardInterrupt:
        return 130
    except FeatctlError as exc:
        print(f"featctl: {exc}", file=sys.stderr)
        return 1
