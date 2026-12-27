---
name: featctl
description: Outcome & Preview-First feature delivery harness for coding agents.
---

# /featctl <feature-id>

Run every command from the primary repository checkout (never inside `.featctl/`).

## Loop

1. **Outcome & Preview**: Ensure `.featctl/<id>/outcome.md` states concrete Outcomes, Invariants, and Non-Goals. Run `featctl preview <id>` to expose an Ephemeral Live Preview for human sign-off.
2. **Build (`roles/builder.md`)**: Load `roles/builder.md` only when implementing the feature and adding repository-native unit/integration tests.
3. **Verify & Bundle**: Run `featctl bundle <id>` to execute L1-L4 repository verification and emit `.featctl/<id>/evidence-bundle.json`.
4. **Independent Check (`roles/checker.md`)**: For Tier 2 / Tier 3 changes (or when invariant files changed), hand off to an independent Product Checker following `roles/checker.md`. Never self-approve.
5. **Ship**: After explicit user approval, run `featctl ship <id> --dry-run` to inspect, then `featctl ship <id>` to create or update the Draft Pull Request. Never auto-merge.
