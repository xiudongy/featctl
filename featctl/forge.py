"""Git helpers, worktree isolation, and pluggable ForgeAdapter Protocol (GitHub, GitLab, Local)."""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path
from typing import Any, Protocol

from featctl import FeatctlError
from featctl.bundle import atomic_write_json, utc_now_iso
from featctl.config import matches_any

_MIGRATION_PREFIX_RE = re.compile(r"^(\d+)[_-]")


def run_git(root: Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=root,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise FeatctlError(f"git {' '.join(args)} failed: {proc.stderr.strip()}")
    return proc.stdout.strip()


def git_root(cwd: Path) -> Path:
    return Path(run_git(cwd, "rev-parse", "--show-toplevel")).resolve()


def git_head_sha(root: Path) -> str:
    return run_git(root, "rev-parse", "HEAD")


def git_current_branch(root: Path) -> str:
    return run_git(root, "rev-parse", "--abbrev-ref", "HEAD")


def _clean_rel_paths(raw: str) -> set[str]:
    paths: set[str] = set()
    for line in raw.splitlines():
        item = line.strip()
        if not item:
            continue
        if item == ".featctl" or item.startswith(".featctl/"):
            continue
        paths.add(item)
    return paths


def git_changed_files(
    root: Path,
    base_ref: str,
    *,
    include_working_tree: bool = True,
) -> list[str]:
    """Return sorted relative POSIX paths changed between base_ref and HEAD (+ working tree/untracked)."""
    try:
        committed = run_git(root, "diff", "--name-only", f"{base_ref}...HEAD")
    except FeatctlError:
        committed = run_git(root, "diff", "--name-only", base_ref, "HEAD")

    changed = _clean_rel_paths(committed)
    if include_working_tree:
        for git_args in (
            ("diff", "--cached", "--name-only"),
            ("diff", "--name-only"),
            ("ls-files", "--others", "--exclude-standard"),
        ):
            changed |= _clean_rel_paths(run_git(root, *git_args))
    return sorted(changed)


def normalize_remote_ref(ref: str) -> str:
    """Strip common remote/ref prefixes so origin/main and refs/remotes/origin/main map to main."""
    cleaned = ref.strip()
    for prefix in ("refs/remotes/origin/", "refs/heads/", "origin/"):
        if cleaned.startswith(prefix):
            return cleaned.removeprefix(prefix)
    return cleaned


def verify_remote(root: Path, branch: str, base: str, head: str, merge_base: str) -> None:
    """Check actual remote refs, not potentially stale tracking branches."""
    remote_branch = normalize_remote_ref(branch)
    remote_base = normalize_remote_ref(base)
    refs = run_git(
        root,
        "ls-remote",
        "--heads",
        "origin",
        f"refs/heads/{remote_branch}",
        f"refs/heads/{remote_base}",
    )
    remote = {name: sha for sha, name in (line.split() for line in refs.splitlines())}
    if remote.get(f"refs/heads/{remote_branch}") != head:
        raise FeatctlError(f"Push the verified commit to origin/{remote_branch} before publishing.")
    target = remote.get(f"refs/heads/{remote_base}")
    if not target or run_git(root, "merge-base", target, head) != merge_base:
        raise FeatctlError(f"Target origin/{remote_base} changed. Fetch and re-run bundle.")


def git_resolve_fresh_base(
    root: Path,
    base_ref: str,
    *,
    fetch: bool = True,
    timeout_sec: int = 15,
) -> tuple[str, dict[str, Any]]:
    """Resolve the freshest start ref for a new worktree, optionally fetching origin/<base>."""
    info: dict[str, Any] = {
        "requested_base": base_ref,
        "resolved_base": base_ref,
        "fetched": False,
    }
    if not fetch:
        return base_ref, info

    has_origin = (
        subprocess.run(
            ["git", "remote", "get-url", "origin"],
            cwd=root,
            capture_output=True,
            text=True,
            check=False,
        ).returncode
        == 0
    )
    if not has_origin:
        return base_ref, info

    remote_branch = normalize_remote_ref(base_ref)
    try:
        proc = subprocess.run(
            ["git", "fetch", "--quiet", "origin", remote_branch],
            cwd=root,
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            check=False,
        )
    except subprocess.TimeoutExpired:
        info["warning"] = (
            f"Timed out fetching origin/{remote_branch}; branching from local '{base_ref}' which may be stale."
        )
        return base_ref, info

    if proc.returncode == 0:
        remote_ref = f"origin/{remote_branch}"
        has_ref = (
            subprocess.run(
                ["git", "rev-parse", "--verify", "--quiet", remote_ref],
                cwd=root,
                capture_output=True,
                text=True,
                check=False,
            ).returncode
            == 0
        )
        if has_ref:
            info["fetched"] = True
            info["resolved_base"] = remote_ref
            return remote_ref, info
    else:
        detail = (proc.stderr or proc.stdout).strip().splitlines()[:1]
        reason = f" ({detail[0]})" if detail else ""
        info["warning"] = (
            f"Could not fetch origin/{remote_branch}{reason}; branching from local '{base_ref}' which may be stale."
        )
    return base_ref, info


def git_check_merge_and_migrations(
    root: Path,
    *,
    base_ref: str,
    head_sha: str,
    changed_files: list[str],
    migration_paths: tuple[str, ...],
) -> dict[str, Any]:
    """Read-only check for merge conflicts (via git merge-tree) and duplicate migration prefixes."""
    target_ref = base_ref
    remote_candidate = f"origin/{normalize_remote_ref(base_ref)}"
    if (
        base_ref != remote_candidate
        and subprocess.run(
            ["git", "rev-parse", "--verify", "--quiet", remote_candidate],
            cwd=root,
            capture_output=True,
            check=False,
        ).returncode
        == 0
    ):
        target_ref = remote_candidate

    proc = subprocess.run(
        ["git", "merge-tree", "--write-tree", "--name-only", target_ref, head_sha],
        cwd=root,
        capture_output=True,
        text=True,
        check=False,
    )
    result: dict[str, Any] = {
        "target_ref": target_ref,
        "status": "pass",
        "conflict_files": [],
        "migration_collisions": [],
    }

    tree_sha = ""
    lines = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
    if lines and re.fullmatch(r"[0-9a-f]{40}", lines[0]):
        tree_sha = lines[0]

    if proc.returncode != 0:
        # With --write-tree --name-only, lines after tree SHA up to blank/CONFLICT messages list conflicted files.
        conflicts: list[str] = []
        for raw_line in proc.stdout.splitlines()[1:]:
            stripped = raw_line.strip()
            if not stripped:
                break
            if stripped.startswith("CONFLICT"):
                continue
            conflicts.append(stripped)
        if not conflicts and "unknown option" in (proc.stderr or "").lower():
            result["status"] = "skipped"
            result["reason"] = "git merge-tree --write-tree unavailable"
            return result
        result["status"] = "fail"
        result["conflict_files"] = sorted(set(conflicts))
    elif tree_sha:
        # Inspect merged tree for duplicate numeric migration prefixes in the same directory.
        ls_proc = subprocess.run(
            ["git", "ls-tree", "-r", "--name-only", tree_sha],
            cwd=root,
            capture_output=True,
            text=True,
            check=False,
        )
        if ls_proc.returncode == 0 and migration_paths:
            changed_set = set(changed_files)
            by_dir_prefix: dict[tuple[str, str], list[str]] = {}
            for path_str in ls_proc.stdout.splitlines():
                rel = path_str.strip()
                if not rel or not matches_any(rel, migration_paths):
                    continue
                p = Path(rel)
                m = _MIGRATION_PREFIX_RE.match(p.name)
                if not m:
                    continue
                key = (p.parent.as_posix(), m.group(1))
                by_dir_prefix.setdefault(key, []).append(rel)
            collisions = [
                {"directory": directory, "prefix": prefix, "files": sorted(files)}
                for (directory, prefix), files in sorted(by_dir_prefix.items())
                if len(files) > 1 and any(f in changed_set for f in files)
            ]
            if collisions:
                result["status"] = "fail"
                result["migration_collisions"] = collisions

    return result


def git_create_worktree(
    root: Path,
    *,
    branch_name: str,
    worktree_path: Path,
    base_ref: str,
) -> Path:
    """Create an isolated git worktree on branch_name starting from base_ref."""
    if worktree_path.exists():
        return worktree_path
    worktree_path.parent.mkdir(parents=True, exist_ok=True)
    # Reuse branch if it already exists, otherwise create a new branch from base_ref.
    branch_exists = subprocess.run(
        ["git", "show-ref", "--verify", "--quiet", f"refs/heads/{branch_name}"],
        cwd=root,
        check=False,
    ).returncode == 0
    if branch_exists:
        run_git(root, "worktree", "add", str(worktree_path), branch_name)
    else:
        run_git(root, "worktree", "add", "-b", branch_name, str(worktree_path), base_ref)
    return worktree_path


def git_create_detached_worktree(
    root: Path,
    *,
    commit_sha: str,
    worktree_path: Path,
) -> Path:
    """Create a temporary detached git worktree pinned to commit_sha."""
    worktree_path.parent.mkdir(parents=True, exist_ok=True)
    run_git(root, "worktree", "add", "--detach", str(worktree_path), commit_sha)
    return worktree_path


def git_remove_worktree(root: Path, worktree_path: Path) -> None:
    """Remove an isolated git worktree safely."""
    if not worktree_path.exists():
        return
    run_git(root, "worktree", "remove", "--force", str(worktree_path))


def git_actor(root: Path) -> str:
    try:
        name = run_git(root, "config", "user.name")
    except FeatctlError:
        name = "unknown"
    return f"builder:{name or 'unknown'}"


class ForgeAdapter(Protocol):
    """Minimal four-method interface decoupling featctl from any specific Git forge."""

    def fetch_ticket(self, ticket_id: str) -> dict[str, Any]: ...
    def current_user(self) -> str: ...
    def remote_base_sha(self, branch: str) -> str: ...
    def upsert_draft_pull_request(
        self, *, branch: str, base: str, title: str, body: str
    ) -> dict[str, Any]: ...


class GitHubAdapter:
    """ForgeAdapter backed by the official GitHub CLI (`gh`), strictly draft-only."""

    def __init__(self, root: Path) -> None:
        self.root = root

    def _gh(self, *args: str) -> str:
        proc = subprocess.run(
            ["gh", *args],
            cwd=self.root,
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise FeatctlError(f"gh {' '.join(args)} failed: {proc.stderr.strip()}")
        return proc.stdout.strip()

    def fetch_ticket(self, ticket_id: str) -> dict[str, Any]:
        raw = self._gh("issue", "view", ticket_id, "--json", "number,title,url")
        return json.loads(raw)

    def current_user(self) -> str:
        return self._gh("api", "user", "--jq", ".login")

    def remote_base_sha(self, branch: str) -> str:
        return run_git(self.root, "rev-parse", f"origin/{normalize_remote_ref(branch)}")

    def upsert_draft_pull_request(
        self, *, branch: str, base: str, title: str, body: str
    ) -> dict[str, Any]:
        target_base = normalize_remote_ref(base)
        existing = self._gh(
            "pr",
            "list",
            "--head",
            branch,
            "--base",
            target_base,
            "--json",
            "number,url,isDraft,headRefOid",
            "--limit",
            "1",
        )
        items = json.loads(existing) if existing else []
        if items:
            if not items[0]["isDraft"] or items[0]["headRefOid"] != git_head_sha(self.root):
                raise FeatctlError("Existing PR must be a draft at the verified commit.")
            pr_num = str(items[0]["number"])
            self._gh("pr", "edit", pr_num, "--title", title, "--body", body)
            return {"action": "updated", "number": items[0]["number"], "url": items[0]["url"]}

        url = self._gh(
            "pr",
            "create",
            "--draft",
            "--base",
            target_base,
            "--head",
            branch,
            "--title",
            title,
            "--body",
            body,
        )
        return {"action": "created", "url": url}


class GitLabAdapter:
    """ForgeAdapter backed by GitLab CLI (`glab`), strictly draft-only."""

    def __init__(self, root: Path) -> None:
        self.root = root

    def _glab(self, *args: str) -> str:
        proc = subprocess.run(
            ["glab", *args],
            cwd=self.root,
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise FeatctlError(f"glab {' '.join(args)} failed: {proc.stderr.strip()}")
        return proc.stdout.strip()

    def fetch_ticket(self, ticket_id: str) -> dict[str, Any]:
        return {"id": ticket_id, "raw": self._glab("issue", "view", ticket_id)}

    def current_user(self) -> str:
        return self._glab("api", "user")

    def remote_base_sha(self, branch: str) -> str:
        return run_git(self.root, "rev-parse", f"origin/{normalize_remote_ref(branch)}")

    def upsert_draft_pull_request(
        self, *, branch: str, base: str, title: str, body: str
    ) -> dict[str, Any]:
        target_base = normalize_remote_ref(base)
        out = self._glab(
            "mr", "create", "--draft", "--source-branch", branch, "--target-branch", target_base,
            "--title", title, "--description", body,
        )
        return {"action": "created", "url": out}


class LocalOfflineAdapter:
    """Offline ForgeAdapter for local development, air-gapped teams, and automated tests."""

    def __init__(self, root: Path, feature_dir: Path) -> None:
        self.root = root
        self.feature_dir = feature_dir

    def fetch_ticket(self, ticket_id: str) -> dict[str, Any]:
        return {"id": ticket_id, "title": f"Offline ticket {ticket_id}"}

    def current_user(self) -> str:
        return "local-user"

    def remote_base_sha(self, branch: str) -> str:
        return run_git(self.root, "rev-parse", branch)

    def upsert_draft_pull_request(
        self, *, branch: str, base: str, title: str, body: str
    ) -> dict[str, Any]:
        receipt = {
            "provider": "local",
            "action": "created",
            "draft": True,
            "branch": branch,
            "base": base,
            "title": title,
            "body": body,
            "shipped_at": utc_now_iso(),
        }
        receipt_path = self.feature_dir / "ship-receipt.json"
        atomic_write_json(receipt_path, receipt)
        return {"action": "created", "url": f"local://{receipt_path.name}", "receipt": str(receipt_path)}


def get_forge(provider: str, root: Path, feature_dir: Path) -> ForgeAdapter:
    if provider == "github":
        return GitHubAdapter(root)
    if provider == "gitlab":
        return GitLabAdapter(root)
    if provider == "local":
        return LocalOfflineAdapter(root, feature_dir)
    raise FeatctlError(f"Unsupported forge provider: {provider}")
