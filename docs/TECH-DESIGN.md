# featctl v0.5 · Verification First

[中文](TECH-DESIGN.zh-CN.md) · [Workflow](../featctl/skill/SKILL.md) · [Verification methods](../featctl/skill/references/verification.md)

## The boundary

The agent chooses scenarios, independent oracles and actual environments before writing production code. The repository owns its tools, test data, budgets and CI jobs. The CLI does not choose a test strategy, drive browsers, schedule reviewers, poll CI or merge. A different checker actor is an advisory label.

## Three files per feature

- `outcome.md` contains the Outcome, Invariants, Non-Goals and a Verification list. Verification items are human-readable text. Only configured repository commands run.
- `preview.json` records the approved document digest and optional mock path and digest. The default mock is `design-mock.html` if present. A URL is a preview aid. An implementation commit preserves approval. Changing approved bytes, including whitespace, requires restoring them or confirming the revised design.
- `evidence-bundle.json` schema 5 records repository results, local file digests, input identity and optional Agent assessment. The final run requires a clean worktree before and after verification. `ship` rechecks the worktree, HEAD, base ref, merge-base, config, design, preview and referenced files. A base tip advance alone does not invalidate branch-only tests. A Git hash cannot authenticate people or date a screenshot.

## Runner contract

The existing TOML slots `l1_command`, `l2_command` and `l3_e2e_command` run in the checkout via Bash. Any can combine techniques. The runner controls required checks and must return nonzero on failure. Its optional final stdout line may be:

```json
{"checks":[{"inv":"INV-01","case":"lost_ack","status":"pass","observed":"accepted=1","artifact":"artifacts/retry.json"}]}
```

`inv`, `case` and `status` identify each result. Optional `state`, `observed` and `artifact` are strings. An artifact path is relative to the feature directory and must name a nonempty regular file under `artifacts/` without symlinks. A reported fail blocks even on exit 0. Skipped, xfail, pending and malformed rows never count as a pass. Runner fields cannot override process status, exit code or scope. No JSON is required. Source references and local visual files alone do not establish that a test ran.

## Draft publication

- Tier is the higher of the declaration and matched paths. Tier 2/3 or an active design requires approval. Tier 1 CLI use without a design retains its shortcut. The Skill asks once per version. v0.4 approvals remain labeled legacy. Rebuild old bundles.
- A failed command or smoke check blocks publication. Missing environment locally yields `skipped_env`, in CI it fails. Tier 3 requires full passing L2. A reported L3 mutation score must meet the configured Tier 2/3 minimum. L4 protected paths prompt review. No mandatory second sign-off.
- Visual mode `auto` requires a nonempty image or video for a matching UI path or mock. `always` and `off` remain available. The agent evaluates page state and assertions. No files are uploaded. Supply accessible report links through `bundle --summary`. Review sensitive content before publishing.
- `ready_to_ship` concerns Draft eligibility only. `ship --dry-run` checks local evidence and outbound text. Actual publication checks the current remote head and base on origin. Local mode needs no network. The agent follows pending PR checks separately. Merge policy stays in CI.
