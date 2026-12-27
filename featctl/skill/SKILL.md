---
name: featctl
description: Outcome & Preview-First feature delivery harness for coding agents.
---

# /featctl <feature-id>

Run every command from the primary repository checkout (or an isolated `.featctl/worktrees/<id>` worktree).

## Loop

1. **Scaffold & Isolate (`featctl new`)**: Start every feature with `featctl new <id> --tier <1|2|3> --flag <FLAG_NAME> --worktree` to create a clean Git worktree, scaffold `.featctl/<id>/outcome.md` with `[INV-01]` invariant IDs, and review surfaced repository learnings from `.featctl/memory.md`.
2. **Outcome & Live Preview (`featctl preview`)**: Fill concrete Outcomes, `[INV-XX]` Invariants, and Non-Goals. Run `featctl preview <id>` (with `preview.smoke_command` or `--smoke-command` and automatic Feature Flag env injection) to verify live behavior and capture human `--approve` sign-off.
3. **Build (`roles/builder.md`)**: Load `roles/builder.md` when implementing the feature and writing repository-native unit/integration tests tagged with `INV-XX` IDs.
4. **Verify & Bundle (`featctl bundle`)**: Run `featctl bundle <id> --explain` (add `--scoped` for fast local iteration on Tier 1/2) to inspect exact Risk Tier triggers, run L1–L4 with env-aware local checks, build the Invariant-to-Test coverage matrix, and emit `.featctl/<id>/evidence-bundle.json`.
5. **Independent Check (`roles/checker.md`)**: For Tier 2 / Tier 3 changes (or when invariant files changed), hand off to an independent Product Checker following `roles/checker.md`. Never self-approve.
6. **Ship & Learn (`featctl ship` / `featctl learn`)**: After explicit user approval, run `featctl ship <id> --dry-run` then `featctl ship <id>` to create or update the Draft Pull Request (never auto-merge). Capture durable repo-specific pitfalls with `featctl learn <id> --note "..."` so future runs benefit automatically.
