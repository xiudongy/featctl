# featctl v2 Technical Design Specification (Outcome & Preview-First)

> An ultra-thin, zero-dependency Feature Delivery Harness for AI-native engineering teams built around **Outcome & Preview-First alignment, Risk-Tiered Autonomy, Repository-Native Compound Verification, and Post-Deploy Learning Loops**.

## 1. First Principles

Bugfix remediation (`fixctl`) starts with an existing oracle: a reproduction fails on `base` (`exit 1`) and passes on `fix` (`exit 0`). Feature delivery has no pre-existing failure; real constraints are discovered during building and interactive testing.

`featctl v2` replaces heavy pre-code JSON waterfall contracts and disposable scratch probes with six core principles:

1. **Start with Outcomes, Not Tasks**: Align upfront on a 1-page `outcome.md` stating observable business Outcomes, non-negotiable Invariants, and explicit Non-Goals.
2. **Make Experimentation Cheap**: Put an **Ephemeral Live Preview** in front of a human early—3 seconds of real interaction catches design flaws that 50 lines of abstract JSON hide.
3. **Verification Determines Autonomy**: Route changes across three risk tiers (`tier_1`, `tier_2`, `tier_3`) based on reversibility and touched paths, with strict anti-downgrade enforcement.
4. **Human Ownership, Agent Autonomy**: Humans make high-leverage decisions (Preview sign-off, Invariant definition, high-risk approval, release authorization); agents handle implementation, testing, and evidence aggregation.
5. **Make Knowledge an Organizational Asset**: Durable contract, invariant, and property tests live in the repository and Continuous Integration—never as throwaway `.featctl/` scripts.
6. **Build the Factory While Delivering the Product**: Every feature closes the loop `Outcome -> Preview -> Verify -> Ship -> Monitor -> Learn`, feeding newly discovered edge cases back into permanent repository invariants.

## 2. Four-Command Ultra-Thin Harness

All commands run from the primary repository checkout (never inside `.featctl/`):

| Command | Responsibility |
| :--- | :--- |
| `featctl init` | Write `.featctl.toml`, ignore `.featctl/` in `.gitignore`, optionally install `/featctl` Skill Pack (`claude`, `codex`, `antigravity`) |
| `featctl preview <id>` | Scaffold/validate `.featctl/<id>/outcome.md`, run `[preview] up_command` or record Preview URL, and capture human Preview sign-off (`--approve`) |
| `featctl bundle <id>` | Compute effective Risk Tier (with anti-downgrade), execute L1–L4 verification funnel, validate mutation kill rate and independent Product Checker sign-off, emit `.featctl/<id>/evidence-bundle.json` |
| `featctl ship <id>` | Verify `evidence-bundle.json` matches exact `HEAD`, verify all risk-tier gates and deterministic Privacy Scan, render deterministic 1-page Decision View Markdown, and upsert a Draft Pull Request via `ForgeAdapter` |

## 3. Risk-Tiered Autonomy

| Tier | Typical Changes | Enforced Gates |
| :--- | :--- | :--- |
| **Tier 1 (`tier_1`)** | Reversible Two-Way Door UI or Feature-Flagged additive code | All configured L1–L4 checks pass |
| **Tier 2 (`tier_2`)** | Cross-module changes, Database Schema migrations, Application Programming Interface schemas | L1–L4 pass + Human Live Preview `--approve` + Independent Product Checker `--checker-approve` (distinct actor from Builder) + Mutation kill-rate gate |
| **Tier 3 (`tier_3`)** | One-Way Door ledger/auth/security boundaries or irreversible migrations | All Tier 2 gates + L2 invariant/property tests must be configured and passing |

Any new Git commit automatically invalidates prior `evidence-bundle.json` and Product Checker approvals.

## 4. Four-Layer Repository-Native Verification Funnel

1. **L1 Static & Contracts**: Type checks, linters, OpenAPI/schema backward compatibility, migration reversibility (`up -> down -> up`).
2. **L2 Invariants & Property-Based Testing**: Business invariants (idempotency, conservation laws, permission matrices, state transitions) grounded in shared domain Ontology.
3. **L3 Real-Environment E2E & Mutation Gate**: Critical-path E2E on Live Preview plus incremental Mutation Testing (`mutation_kill_rate >= mutation_min_kill_rate`).
4. **L4 Continuous Integration Tamper & Role Check**: Verifies protected invariant paths were not silently weakened by Product Builder without an independent Product Checker sign-off, alongside deterministic outbound Privacy Scanning (known secret patterns + exact `.env` values `>= 8` chars, never logging plaintext).

## 5. Pluggable `ForgeAdapter` Protocol

Remote forge operations sit behind a 4-method Python `Protocol` (`fetch_ticket`, `current_user`, `remote_base_sha`, `upsert_draft_pull_request`) with built-in `GitHubAdapter`, `GitLabAdapter`, and `LocalOfflineAdapter`. `forge.auto_merge = "off"` is hard-enforced.
