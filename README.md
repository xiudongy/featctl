# featctl

[中文文档](README.zh-CN.md) · [Technical Design (EN)](docs/TECH-DESIGN.md) · [技术设计规范 (ZH)](docs/TECH-DESIGN.zh-CN.md)

An **Outcome & Preview-First**, risk-tiered Feature Delivery Harness and `/featctl` Skill Pack for AI coding agents (**Claude Code**, **Codex**, **Antigravity**).

Zero third-party runtime dependencies. Pure Python 3.12+ standard library.

## Why featctl?

Fixing a bug and shipping a feature are fundamentally different problems. A bug already has a deterministic oracle (reproduce failure on `base`, pass on `fix`). A feature has **no pre-existing failure**—discovery happens while building.

`featctl` avoids heavy pre-code waterfall contracts and disposable scratch scripts. Instead, it combines four principles:

1. **Outcome & Preview First**: Start with a 1-page `outcome.md` (Outcomes, Invariants, Non-Goals) and put an **Ephemeral Live Preview** in front of a human early—before hardening production code.
2. **Verification Determines Autonomy**: Automatically classify changes into **Tier 1 (Two-Way Door)**, **Tier 2 (Cross-Module / Schema / API)**, or **Tier 3 (One-Way Door / Ledger / Auth)** with strict anti-downgrade rules.
3. **Repository-Native Compound Verification**: Run your repository's durable L1 (static/contracts), L2 (invariants/property tests), L3 (E2E + mutation kill-rate gate), and L4 (Continuous Integration tamper & role-separation check).
4. **Ultra-Thin Harness + Decision View**: Aggregate everything into a standardized `evidence-bundle.json` and render a one-page Draft Pull Request Decision View. Never auto-merges.

## Quick Start

Requirements: macOS or Linux, Python 3.12+, Git, Bash (plus authenticated `gh` for GitHub or `glab` for GitLab, or `--forge local` for offline use).

```bash
# Recommended: isolated global install via uv (no git clone required)
uv tool install git+https://github.com/xiudongy/featctl.git

# Or run once without installing
uvx --from git+https://github.com/xiudongy/featctl.git featctl init --runtime codex

# Alternative via pipx
pipx install git+https://github.com/xiudongy/featctl.git
```

Initialize inside your project repository:

```bash
cd /path/to/your/project
featctl init --runtime codex --forge github   # runtime: claude | codex | antigravity
```

## Four Commands

| Command | Purpose |
| :--- | :--- |
| `featctl init` | Create `.featctl.toml`, add `.featctl/` to `.gitignore`, and optionally install `/featctl` Skill Pack |
| `featctl preview <id>` | Scaffold/validate `.featctl/<id>/outcome.md`, launch or record Ephemeral Live Preview, and capture human sign-off (`--approve`) |
| `featctl bundle <id>` | Compute effective Risk Tier, run L1–L4 verification funnel, enforce mutation kill-rate & role separation, and emit `evidence-bundle.json` |
| `featctl ship <id>` | Verify `HEAD` matches bundle, check all risk-tier gates & deterministic Privacy Scan, and create/update a Draft Pull Request (`--dry-run` to preview) |

## Risk Tiers

| Tier | Trigger | Required Ship Gates |
| :--- | :--- | :--- |
| **Tier 1** (`tier_1`) | Additive / reversible low-risk changes | All configured L1–L4 checks pass |
| **Tier 2** (`tier_2`) | Touches `tier2_paths` (e.g. `migrations/**`, `api/schema/**`) or escalated in `outcome.md` | L1–L4 pass + Human Live Preview `--approve` + Independent Product Checker `--checker-approve` + Mutation kill-rate gate |
| **Tier 3** (`tier_3`) | Touches `tier3_paths` (e.g. `src/ledger/**`, `src/auth/**`) or escalated in `outcome.md` | All Tier 2 gates + L2 invariant/property tests must be configured and passing |

Any new commit automatically invalidates prior `evidence-bundle.json` and Product Checker approvals.

## Development & Testing

```bash
python3 -m unittest discover -s tests -v
```

With dev tools installed (`pip install -e ".[dev]"`):

```bash
ruff check featctl tests
pyright
pytest -q
```

## License

MIT License. See [LICENSE](LICENSE).
