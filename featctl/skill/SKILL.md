---
name: featctl
description: Deliver a feature from an observable outcome and verification plan through implementation, repository tests and a Draft PR.
---

# /featctl <feature-id>

**Define success. Design verification. Build autonomously. Ship with evidence.**

You own the work. The role files are instructions for you. They do not start other agents. The CLI records facts, runs configured commands and publishes drafts. You decide whether the evidence supports the claims.

1. **Define success.** Work at the repository root. Inspect existing changes. Use `featctl new <id>` on a feature branch, or add `--worktree` for isolation and switch to the returned worktree. Resume an existing feature in its own checkout. Read relevant learnings and [designer](roles/designer.md). Find the nearest implementation, tests and CI job. Write the user-visible outcome and boundaries in `.featctl/<id>/outcome.md`.
2. **Design verification before production code.** Describe a plausible wrong implementation and the observable fact that would expose it. Reuse existing tests where sufficient. Consult the [verification guide](references/verification.md) as needed. Show the human the outcome, material trade-offs, verification plan and limitations together. Record explicit approval once for that version.
3. **Build autonomously.** Follow [builder](roles/builder.md). Keep fixes and stronger tests within the approved intent. Read [checker](roles/checker.md) when a high-risk change, weakened protection, scope drift or questionable oracle warrants a second look.
4. **Ship with evidence.** Run `featctl bundle <id> --explain` on the final commit, optionally adding `--summary "<observations, report links and gaps>"`. Inspect the bundle and `featctl ship <id> --dry-run`. Publish with `featctl ship <id>` only within the user's authorization. Keep the PR a draft. Follow pending checks on the same commit and update the assessment.

A draft can trigger CI. Never call acceptance complete while a critical scenario is failed, skipped, pending or unobserved. Report the remaining gap and the next concrete action. Never auto-merge.
