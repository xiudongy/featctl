---
name: featctl
description: Deliver a feature from an observable outcome and verification plan through separated Builder and Checker verification to a Draft PR.
---

# /featctl <feature-id>

**Define success. Design verification. Build cleanly. Audit independently. Ship with evidence.**

The CLI enforces commit-bound evidence and Builder/Checker separation. The Builder implements and tests; an independent Checker audits the committed result without seeing the Builder's rationale.

1. **Define success.** Work at the repository root. Inspect existing changes. Use `featctl new <id>` on a feature branch, or add `--worktree` for isolation and switch to the returned worktree. Resume an existing feature in its own checkout. Read relevant learnings and [designer](roles/designer.md). Find the nearest implementation, tests and CI job. Write the user-visible outcome and boundaries in `.featctl/<id>/outcome.md`.
2. **Design verification before production code.** Describe a plausible wrong implementation and the observable fact that would expose it. Reuse existing tests where sufficient. Consult the [verification guide](references/verification.md) as needed. Show the human the outcome, material trade-offs, verification plan and limitations together. Record explicit approval once for that version.
3. **Build cleanly.** Follow [builder](roles/builder.md). Keep fixes and stronger tests within the approved intent. Finish on a clean, committed worktree. Never self-approve as Checker.
4. **Independent check (mandatory for Tier 2/3 and protected invariant edits).**
   - If `[checker].command` is configured, run `featctl check <id>` to execute the Checker inside a temporary detached worktree at `HEAD` with a Builder-rationale-free review pack.
   - Otherwise, run `featctl check <id> --pack` to emit `.featctl/<id>/checker-pack.json`, `checker-diff.patch`, and `checker-prompt.md` (which exclude Builder notes and `agent_summary`), and hand ONLY those files to a **fresh independent Checker session/subagent** following [checker](roles/checker.md).
   - The Checker executes real adversarial probes and records its structured verdict (`approve` or `request_changes`) via `featctl check <id> --result-file <path> --pack-sha <sha>` (or `--verdict ...`).
   - If `request_changes` is returned (on any tier), the Builder fixes each finding with regression tests, commits, and re-runs `featctl check <id>` on the new commit. A new commit automatically invalidates the prior verdict.
5. **Ship with evidence.** Run `featctl bundle <id> --explain` on the final commit, optionally adding `--summary "<observations, report links and gaps>"`. Inspect `ready_to_ship`, `blockers`, and `featctl ship <id> --dry-run`. Publish with `featctl ship <id>` only within the user's authorization. Keep the PR a draft. Follow pending checks on the same commit and update the assessment.

A draft can trigger CI. Never call acceptance complete while a critical scenario is failed, skipped, pending or unobserved. Never bypass Checker gates or fabricate passing checks. Never auto-merge.
