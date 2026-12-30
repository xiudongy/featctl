"""Local evidence identity. The design survives commits, the verification run does not."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

from featctl import FeatctlError
from featctl.forge import git_head_sha, run_git


def digest(path: Path) -> str:
    if path.is_symlink():
        raise FeatctlError(f"Refusing symlink: {path}")
    if not path.is_file():
        return ""
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def artifact_digest(fdir: Path, ref: str) -> str:
    path = fdir / ref
    if (
        not ref.startswith("artifacts/")
        or ".." in Path(ref).parts
        or path.resolve() != path.absolute()
        or not path.is_file()
        or not path.stat().st_size
    ):
        raise FeatctlError(f"Missing, empty or unsafe local artifact: {ref}")
    return digest(path)


def design_inputs(root: Path, fdir: Path, mock_path: str) -> dict[str, str]:
    return {
        "outcome_sha256": digest(fdir / "outcome.md"),
        "mock_path": mock_path,
        "mock_sha256": digest(root / mock_path) if mock_path else "",
    }


def snapshot(root: Path, fdir: Path, base: str, mock_path: str) -> dict[str, Any]:
    head = git_head_sha(root)
    return {
        "head": head,
        "base_ref": base,
        "merge_base": run_git(root, "merge-base", base, head),
        "worktree_dirty": bool(
            run_git(
                root, "status", "--porcelain", "--untracked-files=normal", "--", ".", ":(exclude).featctl"
            )
        ),
        "config_sha256": digest(root / ".featctl.toml"),
        "preview_sha256": digest(fdir / "preview.json"),
        "checker_pack_sha256": digest(fdir / "checker-pack.json"),
        "checker_review_sha256": digest(fdir / "checker-review.json"),
        **design_inputs(root, fdir, mock_path),
    }


def snapshot_changes(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    changes = [key for key, value in after.items() if before.get(key) != value]
    if before.get("worktree_dirty") or after["worktree_dirty"]:
        changes.append("dirty worktree")
    return changes
