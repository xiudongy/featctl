# featctl v0.8 · Technical Design

[中文](TECH-DESIGN.zh-CN.md) · [Workflow](../featctl/skill/SKILL.md) · [Verification methods](../featctl/skill/references/verification.md)

## The boundary

The agent chooses scenarios, independent oracles and actual environments before writing production code. The repository owns its tools, test data, budgets and CI jobs. The CLI does not choose a test strategy, drive browsers, schedule reviewers, poll CI or merge. It enforces commit-bound evidence, Designer/Builder/Checker separation, and read-only preflight checks before opening a Draft PR.

## Feature state files (`.featctl/<id>/`)

- `outcome.md` contains the Outcome, Invariants (`[INV-xx]`), Non-Goals and Verification plan. Only configured repository commands run.
- `base-ref` (created by `new --worktree`) persists the resolved fresh base ref (e.g. `origin/main`) so `check`, `bundle`, and `ship` all diff, snapshot, preflight, and verify remotes against one consistent base.
- `preview.json` records the approved `outcome.md` digest and optional mock path and digest (`design-mock.html` by default if present). Implementation commits preserve approval; changing approved bytes requires restoring them or confirming the revised design.
- `checker-pack.json`, `checker-diff.patch`, `checker-prompt.md` (plus `checker-incremental.patch` on follow-up rounds after `request_changes`) form a deterministic, idempotent, Builder-rationale-free audit pack bound to `HEAD` and approved inputs. `checker-review.json` stores the Checker's structured verdict (`approve` or `request_changes`), checks run, findings, and prior round history.
- `evidence-bundle.json` (schema 5) records L1–L4 results, unified invariant coverage (changed test `[INV-xx]` refs + passing Checker probes), `merge_preflight`, local visual artifact digests, `warnings`, `blockers`, and optional `agent_summary`. The final run requires a clean worktree before and after verification.

## Runner contract

The TOML slots `l1_command`, `l2_command` and `l3_e2e_command` run in the checkout via Bash. The runner controls required checks and must return nonzero on failure. Its optional final stdout line may be:

```json
{"checks":[{"inv":"INV-01","case":"lost_ack","status":"pass","observed":"accepted=1","artifact":"artifacts/retry.json"}]}
```

`inv`, `case` and `status` identify each result. Optional `state`, `observed` and `artifact` are strings. An artifact path is relative to the feature directory and must name a nonempty regular file under `artifacts/` without symlinks. A reported fail blocks even on exit 0. Skipped, xfail, pending and malformed rows never count as a pass. Runner fields cannot override process status, exit code or scope.

## Independent Checker (`featctl check`)

- **Isolation**: `checker-pack.json` and `checker-prompt.md` deliberately exclude Builder rationale, conversation history, and `agent_summary`. When `[checker].command` is configured, `featctl check <id>` runs the Checker inside a temporary read-only detached git worktree at `HEAD` and rejects any tracked edits.
- **Incremental follow-up & idempotency**: When a prior `request_changes` exists at an ancestor commit, `check --pack` automatically emits `checker-incremental.patch` (`prev_commit..HEAD`) and lists `prior_findings` so follow-up rounds focus on fixes and regressions. Re-running `check --pack` on the same `HEAD` with unchanged inputs preserves the existing `incremental` context so `pack_sha256` stays idempotent.
- **Commit binding**: Any new commit or approved-input edit marks prior reviews `stale`. An active `request_changes`—or a `stale` review whose `previous_verdict` was `request_changes` on the **same `HEAD`**—blocks `ship`. Requiring `approve` before opening a Draft PR is opt-in via `[checker].enforce = true`.

## Draft publication gates (`bundle` & `ship`)

- **Risk tier**: Higher of `outcome.md` declaration and matched `risk_rules` paths (`tier_1` / `tier_2` / `tier_3`). Tier 2/3 or an active design requires human Design Approval.
- **Verification layers**: Any failed L1/L2/L3 command or smoke check blocks publication. Missing env yields `skipped_env` locally and `fail` in CI. Tier 3 requires full passing L2. A reported L3 mutation score must meet `mutation_min_kill_rate` on Tier 2/3. Unconfigured Tier 2/3 layers or 0% invariant coverage emit explicit `warnings` in both JSON and the PR Decision View.
- **Merge & migration preflight**: Both `bundle` and `ship` run read-only `git merge-tree -z --write-tree --name-only` against the target base (`origin/<base>` if present, else `<base>`). Any merge conflict, git preflight failure, or branch-introduced duplicate numeric migration prefix under `verification.migration_paths` (pairing `.up`/`.down` or `_up`/`_down` files as one logical migration, supporting Unicode paths and SHA-1/SHA-256 repos, ignoring untouched legacy duplicates) blocks `ship`.
- **Visual evidence**: `require_visual_evidence = "auto"` requires a nonempty image/video under `.featctl/<id>/artifacts/` when UI paths or a mock are active.
- **Remote safety**: `ready_to_ship` governs Draft PR creation only. `ship --dry-run` checks local evidence, preflight, and privacy scanner. Remote publication additionally verifies `origin/<branch>` and `origin/<base>` via `git ls-remote`. Merge policy stays in CI.
