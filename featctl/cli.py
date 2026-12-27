"""Four-command featctl v2 CLI: init, preview, bundle, ship."""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

from featctl import FeatctlError, __version__
from featctl.bundle import (
    atomic_write_json,
    build_evidence_bundle,
    render_decision_markdown,
    safe_read_json,
    utc_now_iso,
)
from featctl.config import DEFAULT_TOML, classify_risk, load_settings
from featctl.forge import get_forge, git_actor, git_changed_files, git_current_branch, git_head_sha, git_root, run_git
from featctl.outcome import parse_outcome, scaffold_outcome
from featctl.verify import run_verification_funnel, scan_privacy

RUNTIME_SKILL_DIRS: dict[str, Path] = {
    "claude": Path(".claude/commands/featctl"),
    "codex": Path(".codex/prompts/featctl"),
    "antigravity": Path(".agents/workflows/featctl"),
}


def _feature_dir(root: Path, feature_id: str) -> Path:
    if "/" in feature_id or "\\" in feature_id or ".." in feature_id:
        raise FeatctlError(f"Invalid feature identifier: {feature_id}")
    return root / ".featctl" / feature_id


def _ensure_not_inside_featctl(cwd: Path) -> None:
    if ".featctl" in cwd.parts:
        raise FeatctlError("Run featctl from the repository root checkout, not inside .featctl/.")


def _install_skill(root: Path, runtime: str) -> str:
    target = root / RUNTIME_SKILL_DIRS[runtime]
    source = Path(__file__).resolve().parent / "skill"
    target.mkdir(parents=True, exist_ok=True)
    for rel in (Path("SKILL.md"), Path("roles/builder.md"), Path("roles/checker.md")):
        src_file = source / rel
        if src_file.exists():
            dst_file = target / rel
            dst_file.parent.mkdir(parents=True, exist_ok=True)
            dst_file.write_text(src_file.read_text(encoding="utf-8"), encoding="utf-8")
    return str(target.relative_to(root))


def cmd_init(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    cfg_path = root / ".featctl.toml"
    created_cfg = False
    if not cfg_path.exists() or args.force:
        cfg_path.write_text(DEFAULT_TOML.format(provider=args.forge), encoding="utf-8")
        created_cfg = True

    gitignore = root / ".gitignore"
    existing = gitignore.read_text(encoding="utf-8") if gitignore.exists() else ""
    if ".featctl/" not in existing.splitlines():
        sep = "" if (not existing or existing.endswith("\n")) else "\n"
        gitignore.write_text(f"{existing}{sep}.featctl/\n", encoding="utf-8")

    installed_skill = ""
    if args.runtime:
        installed_skill = _install_skill(root, args.runtime)

    return {
        "command": "init",
        "config_path": str(cfg_path.relative_to(root)),
        "config_written": created_cfg,
        "forge": args.forge,
        "skill_installed": installed_skill or None,
    }


def cmd_preview(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    settings = load_settings(root)
    fdir = _feature_dir(root, args.feature_id)
    outcome_path = fdir / "outcome.md"
    if not outcome_path.exists():
        scaffold_outcome(outcome_path, args.feature_id, title=args.title or f"Feature {args.feature_id}")

    outcome = parse_outcome(outcome_path, expected_id=args.feature_id)
    preview_file = fdir / "preview.json"
    state = safe_read_json(preview_file)

    url = args.url or state.get("url") or settings.preview.url_pattern.format(id=args.feature_id.lower())
    if settings.preview.up_command and not args.approve and not args.url:
        proc = subprocess.run(
            ["bash", "-lc", settings.preview.up_command],
            cwd=root,
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise FeatctlError(f"Preview command failed: {proc.stderr.strip() or proc.stdout.strip()}")
        last = proc.stdout.strip().splitlines()[-1].strip() if proc.stdout.strip() else ""
        if last.startswith("http://") or last.startswith("https://"):
            url = last

    head = git_head_sha(root)
    state["url"] = url
    state["commit_sha"] = head
    state["updated_at"] = utc_now_iso()

    if args.approve:
        state["human_approved_at"] = utc_now_iso()
        state["approved_by"] = args.approver or f"human:{git_actor(root).split(':', 1)[-1]}"

    atomic_write_json(preview_file, state)
    return {
        "command": "preview",
        "feature_id": outcome.feature_id,
        "outcome_path": str(outcome_path.relative_to(root)),
        "declared_tier": outcome.declared_tier,
        "preview": state,
    }


def cmd_bundle(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    settings = load_settings(root)
    fdir = _feature_dir(root, args.feature_id)
    outcome = parse_outcome(fdir / "outcome.md", expected_id=args.feature_id)

    base_ref = args.base or settings.forge.base_branch
    base_sha = run_git(root, "rev-parse", base_ref)
    head_sha = git_head_sha(root)
    changed = git_changed_files(root, base_ref)

    risk_tier, risk_reasons = classify_risk(changed, settings.risk_rules, outcome.declared_tier)
    preview_state = safe_read_json(fdir / "preview.json")
    builder_actor = git_actor(root)

    review_path = fdir / "checker-review.json"
    checker_review = safe_read_json(review_path)
    if args.checker_approve:
        actor = (args.checker or "").strip()
        if not actor:
            raise FeatctlError("--checker-approve requires --checker <actor-id>.")
        if actor == builder_actor:
            raise FeatctlError("Product Checker actor must be distinct from Product Builder actor.")
        checker_review = {
            "actor": actor,
            "verdict": "approve",
            "commit_sha": head_sha,
            "notes": args.notes or "",
            "reviewed_at": utc_now_iso(),
        }
        atomic_write_json(review_path, checker_review)
    elif checker_review and checker_review.get("commit_sha") != head_sha:
        # Any new commit automatically invalidates prior checker approval
        checker_review = {"verdict": "stale", "previous_commit_sha": checker_review.get("commit_sha", "")}

    checker_actor = str(checker_review.get("actor", "")) if checker_review.get("verdict") == "approve" else ""
    verification = run_verification_funnel(
        root=root,
        cfg=settings.verification,
        changed_files=changed,
        risk_tier=risk_tier,
        builder_actor=builder_actor,
        checker_actor=checker_actor,
    )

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
    )

    bundle_path = fdir / "evidence-bundle.json"
    digest = atomic_write_json(bundle_path, bundle)
    return {
        "command": "bundle",
        "feature_id": outcome.feature_id,
        "bundle_path": str(bundle_path.relative_to(root)),
        "evidence_sha256": digest,
        "risk_tier": risk_tier,
        "ready_to_ship": bundle["ready_to_ship"],
        "blockers": bundle["blockers"],
    }


def cmd_ship(args: argparse.Namespace, root: Path) -> dict[str, Any]:
    settings = load_settings(root)
    fdir = _feature_dir(root, args.feature_id)
    bundle_path = fdir / "evidence-bundle.json"
    if not bundle_path.exists():
        raise FeatctlError(f"Missing {bundle_path}; run `featctl bundle {args.feature_id}` first.")

    bundle = safe_read_json(bundle_path)
    head_sha = git_head_sha(root)
    if bundle.get("commit_sha") != head_sha:
        raise FeatctlError(
            f"Stale evidence bundle (bundle commit {str(bundle.get('commit_sha', ''))[:12]} != HEAD {head_sha[:12]}). "
            f"Re-run `featctl bundle {args.feature_id}`."
        )
    if not bundle.get("ready_to_ship"):
        reasons = "; ".join(bundle.get("blockers", ["Unresolved ship gates"]))
        raise FeatctlError(f"Cannot ship {args.feature_id}: {reasons}")

    raw_bytes = bundle_path.read_bytes()
    evidence_sha256 = hashlib.sha256(raw_bytes).hexdigest()
    body = render_decision_markdown(bundle, evidence_sha256)

    privacy_hits = scan_privacy(body, root=root)
    if privacy_hits:
        raise FeatctlError(f"Privacy scanner blocked outbound publish (categories: {', '.join(privacy_hits)}).")

    title = f"[{bundle['feature_id']}] {bundle['title']}"
    branch = git_current_branch(root)
    base = args.base or settings.forge.base_branch
    if branch == base:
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

    forge = get_forge(settings.forge.provider, root, fdir)
    result = forge.upsert_draft_pull_request(branch=branch, base=base, title=title, body=body)
    return {
        "command": "ship",
        "dry_run": False,
        "provider": settings.forge.provider,
        "evidence_sha256": evidence_sha256,
        "pull_request": result,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="featctl", description="Outcome & Preview-First Feature Delivery Harness")
    parser.add_argument("--version", action="version", version=f"featctl {__version__}")
    sub = parser.add_subparsers(dest="subcommand", required=True)

    p_init = sub.add_parser("init", help="Initialize .featctl.toml and optional agent Skill Pack")
    p_init.add_argument("--runtime", choices=sorted(RUNTIME_SKILL_DIRS), default="")
    p_init.add_argument("--forge", choices=["github", "gitlab", "local"], default="github")
    p_init.add_argument("--force", action="store_true")

    p_prev = sub.add_parser("preview", help="Create/validate outcome.md and manage Ephemeral Live Preview")
    p_prev.add_argument("feature_id")
    p_prev.add_argument("--title", default="")
    p_prev.add_argument("--url", default="")
    p_prev.add_argument("--approve", action="store_true", help="Record human Live Preview sign-off")
    p_prev.add_argument("--approver", default="")

    p_bun = sub.add_parser("bundle", help="Run four-layer verification and emit evidence-bundle.json")
    p_bun.add_argument("feature_id")
    p_bun.add_argument("--base", default="")
    p_bun.add_argument("--checker-approve", action="store_true")
    p_bun.add_argument("--checker", default="")
    p_bun.add_argument("--notes", default="")

    p_ship = sub.add_parser("ship", help="Publish Draft Pull Request after verifying all risk-tier gates")
    p_ship.add_argument("feature_id")
    p_ship.add_argument("--base", default="")
    p_ship.add_argument("--dry-run", action="store_true")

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
            "preview": cmd_preview,
            "bundle": cmd_bundle,
            "ship": cmd_ship,
        }
        payload = handlers[args.subcommand](args, root)
        print(json.dumps(payload, indent=2, ensure_ascii=False))
        return 0
    except KeyboardInterrupt:
        return 130
    except FeatctlError as exc:
        print(f"featctl: {exc}", file=sys.stderr)
        return 1
