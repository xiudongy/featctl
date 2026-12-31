---
name: featctl
description: Deliver a feature from an observable outcome and verification plan through separated Designer, Builder, and Checker roles to a Draft PR.
---

# /featctl <feature-id>

**Define success. Design verification. Build cleanly. Audit independently. Ship with evidence.**

Designer, Builder, and Checker have clear context boundaries: Designer aligns scope and verification with the human; Builder implements in a clean context (or fresh subagent) from the approved contract; an independent Checker audits the committed result without seeing the Builder's rationale.

1. **Define success.** Work at the repository root. If `.featctl.toml` is missing, consider `featctl init --detect` so L1/L2/L3 verification commands and migration rules are real rather than skipped. Inspect existing changes. Use `featctl new <id> --worktree` (which fetches the latest `origin/<base>` when online) and switch to the returned worktree. Read relevant learnings and [designer](roles/designer.md). Find the nearest implementation, tests, visual benchmarks, and CI jobs. Write user-visible outcomes and boundaries in `.featctl/<id>/outcome.md`.
2. **Design verification before production code.** Describe a plausible wrong implementation and the observable fact that would expose it. Reuse existing tests where sufficient. Consult the [verification guide](references/verification.md) as needed. Show the human the outcome, material trade-offs, verification plan, and limitations together (plus clickable `design-mock.html` for UI work). Record explicit approval once for that version. Optionally write a concise `.featctl/<id>/context-map.md` (≤ 40 lines of key file paths and constraints, no code dumps) for Builder handoff.
3. **Build cleanly (prefer a fresh Builder context).** After Design Approval on non-trivial features, prefer delegating implementation to a **fresh Builder subagent** handed ONLY `.featctl/<id>/outcome.md`, optional `design-mock.html`, and `context-map.md` so Designer exploration does not bloat Builder context or trigger compaction. Follow [builder](roles/builder.md): run fast scoped checks during iteration (`featctl bundle <id> --scoped` or targeted tests), reference `[INV-xx]` in new tests, run full checks once before commit, and finish on a clean, committed worktree.
4. **Independent check (with incremental follow-up rounds).**
   - Run `featctl check <id> --pack --verify` (or configure `[checker].run_verification = true`) to embed commit-bound machine verification results and emit `.featctl/<id>/checker-pack.json`, `checker-diff.patch`, and `checker-prompt.md` (excluding Builder rationale). On follow-up rounds after `request_changes`, `featctl check --pack` automatically emits `checker-incremental.patch` (`prev_commit..HEAD`) and lists prior findings so Round 2+ focuses on the delta and fixes instead of re-auditing everything from scratch.
   - If `[checker].command` is configured, run `featctl check <id>` to execute the Checker inside a temporary read-only detached worktree at `HEAD`.
   - Otherwise, hand ONLY the pack files to a **fresh independent Checker session/subagent** following [checker](roles/checker.md). The Checker runs routed adversarial probes and records its verdict (`approve` or `request_changes`) via `featctl check <id> --result-file <path> --pack-sha <sha>`.
   - If `request_changes` is returned, the Builder fixes each finding with regression tests, commits, and re-runs `featctl check <id> --pack` on the new commit. A new commit automatically marks the prior verdict `stale`.
5. **Ship with evidence.** Run `featctl bundle <id> --explain` (add `--reuse-pack-verification` if `check --pack --verify` already verified this exact clean `HEAD`) on the final commit, optionally adding `--summary "<observations, report links and gaps>"`. Inspect `ready_to_ship`, `blockers`, `warnings`, `merge_preflight`, and `featctl ship <id> --dry-run`. Publish with `featctl ship <id>` only within the user's authorization. Keep the PR a draft. Follow pending checks on the same commit and update the assessment.

A draft can trigger CI and remote review. Never call acceptance complete while a critical scenario is failed, skipped, pending, or unobserved. Never auto-merge.
