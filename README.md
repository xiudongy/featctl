# featctl

[中文](README.zh-CN.md) · [Technical design](docs/TECH-DESIGN.md) · [v0.5 design rationale (中文)](docs/featctl-v0.5.zh-CN.md)

**Define success. Design verification. Build cleanly. Audit independently. Ship with evidence.**

featctl pairs a seven-command Python CLI (`v0.8.0`) with a Skill for Claude Code, Codex and Antigravity. The Skill separates Designer, Builder, and Independent Checker into clean contexts: Designer aligns the outcome and verification plan with the human; Builder implements from the approved contract (ideally in a fresh session/subagent); and an independent Checker audits the committed diff without seeing the Builder's rationale. Publishing creates a Draft PR with commit-bound evidence and never auto-merges.

## Start

Requirements are Python 3.12+, Git (2.38+ recommended for `merge-tree` preflight), Bash and macOS or Linux. There are no third-party runtime dependencies. Remote publication requires authenticated `gh` or `glab` and an `origin` remote.

```bash
uv tool install git+https://github.com/xiudongy/featctl.git
cd /path/to/your/project
featctl init --runtime codex --forge github
```

Choose `claude`, `codex` or `antigravity`. Use `--forge local` for an offline draft receipt. Edit the generated `.featctl.toml` to configure your repository's verification commands (`l1_command`, `l2_command`, `l3_e2e_command`, `scoped_test_map`, `migration_paths`). Review and commit the setup files before branching. After an upgrade, repeat `init --runtime …` to refresh the installed Skill; omit `--force` to keep your configuration.

Ask the agent to use `/featctl EXPORT-7` with the intended outcome. It writes a short `.featctl/EXPORT-7/outcome.md` and discusses the behavior and evidence with you. A UI mock (`design-mock.html`) is optional. An API change can use Markdown alone.

```markdown
# EXPORT-7: Retry exports
## Outcome
- A timed-out export can finish after a worker restart.
## Invariants
- [INV-01] Each export ID reaches the receiver at most once.
## Non-Goals
- No changes to export formatting.
## Verification
- [INV-01] Drop the first acknowledgement and replay. Expect one accepted event at the controlled receiver even after multiple attempts.
```

## CLI workflow for agents

```bash
featctl new EXPORT-7 --tier 2 --worktree   # fetches origin/<base> (or --no-fetch) and persists base-ref
# Complete outcome.md and obtain explicit human confirmation before recording approval.
featctl preview EXPORT-7 --stage design --approve
# Implement in a clean Builder context, tag new tests with [INV-xx], and commit on a clean worktree.
featctl check EXPORT-7                     # run [checker].command in a detached worktree at HEAD
# Or without [checker].command: emit a Builder-rationale-free pack for a fresh Checker session:
# featctl check EXPORT-7 --pack
# featctl check EXPORT-7 --result-file verdict.json --pack-sha <sha>
# Push the verified branch before remote publication.
featctl bundle EXPORT-7 --explain --summary "Receiver accepted once. Reload pending CI."
featctl ship EXPORT-7 --dry-run
featctl ship EXPORT-7
featctl learn EXPORT-7 --note "Use receiver acceptance counts, not send attempts."
```

- `new --worktree` fetches `origin/<base>` by default (graceful offline warning fallback; `--no-fetch` opts out) and persists `.featctl/<id>/base-ref` so `check`, `bundle`, and `ship` all diff and validate against the same base.
- `check` separates Builder and Checker cleanly: it builds an idempotent, Builder-rationale-free review pack (`checker-pack.json`, `checker-diff.patch`, `checker-prompt.md`), automatically emits `checker-incremental.patch` + `prior_findings` on follow-up rounds after `request_changes`, optionally runs `[checker].command` in a temporary read-only detached git worktree at `HEAD`, and binds verdicts to `HEAD` (auto-marking old reviews `stale` after new commits). Active or same-HEAD `request_changes` always blocks `ship`; set `[checker] enforce = true` if you want local `ship` to require Checker approval before opening a Draft PR.
- `preview --stage live` can run a configured smoke check. Live approval cannot replace a new design approval.
- `bundle` runs L1–L4 verification, merges test `[INV-xx]` references with passing Checker probes in the invariant coverage matrix, surfaces explicit `warnings` when Tier 2/3 verification is unconfigured or 0% covered, and runs read-only `merge_preflight` (`git merge-tree -z` conflict detection + branch-introduced duplicate numeric migration prefix check supporting `.up`/`.down` pairs, Unicode paths, and SHA-1/SHA-256 repos). Use `bundle --scoped` for fast iteration, then re-run from a clean final commit and inspect `ready_to_ship`, `blockers`, and `warnings`.
- `ship` rechecks local inputs, attachments, and `merge_preflight`. Actual remote publication also checks the pushed branch and target on `origin`. A draft can start CI; it does not certify business acceptance.
- v0.4 users can keep their TOML and in-flight approvals. Rebuild old bundles. Legacy approvals are labeled until the next design confirmation.

See the [technical design](docs/TECH-DESIGN.md) and [verification guide](featctl/skill/references/verification.md). Run `python3 -m unittest discover -s tests -v` locally. See [Contributing](CONTRIBUTING.md) for lint and type checks.

[MIT License](LICENSE)
