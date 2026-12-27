# featctl

[中文文档](README.zh-CN.md) · [Technical Design (EN)](docs/TECH-DESIGN.md) · [技术设计规范 (ZH)](docs/TECH-DESIGN.zh-CN.md)

An **Outcome & Preview-First**, risk-tiered Feature Delivery Harness and `/featctl` Skill Pack for AI coding agents (**Claude Code**, **Codex**, **Antigravity**).

Zero third-party runtime dependencies. Pure Python 3.12+ standard library.

## Why featctl?

Fixing a bug and shipping a feature are fundamentally different problems. A bug already has a deterministic oracle (reproduce failure on `base`, pass on `fix`). A feature has **no pre-existing failure**—discovery happens while building.

`featctl` avoids heavy pre-code waterfall contracts and disposable scratch scripts. Instead, it combines four principles:

1. **Outcome & Preview First**: Start with a 1-page `outcome.md` (Outcomes, `[INV-XX]` Invariants, Non-Goals), isolate work in a Git worktree, and run an **Ephemeral Live Preview** with automated smoke checks and Feature Flag injection before hardening production code.
2. **Verification Determines Autonomy**: Automatically classify changes—including staged, unstaged, and untracked files—into **Tier 1 (Two-Way Door)**, **Tier 2 (Cross-Module / Schema / API)**, or **Tier 3 (One-Way Door / Ledger / Auth)** with strict anti-downgrade rules and `--explain` diagnostics.
3. **Repository-Native Compound Verification**: Run durable L1–L4 checks with environment-aware local execution (`skipped_env` locally vs `fail` in CI), scoped L2 routing (`--scoped` for fast Tier 1/2 iteration), and an automated **Invariant-to-Test Coverage Matrix**.
4. **Ultra-Thin Harness + Knowledge Loop**: Aggregate everything into `evidence-bundle.json`, render a one-page Draft Pull Request Decision View (never auto-merges), and compound repo-specific engineering lessons via `featctl learn`.

## Quick Start

Requirements: macOS or Linux, Python 3.12+, Git, Bash (plus authenticated `gh` for GitHub or `glab` for GitLab, or `--forge local` for offline use).

```bash
# Recommended: isolated global install via uv (no git clone required)
uv tool install git+https://github.com/xiudongy/featctl.git

# Upgrade to the latest version
uv tool upgrade featctl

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

## Six Commands

| Command | Purpose |
| :--- | :--- |
| `featctl init` | Create `.featctl.toml`, add `.featctl/` to `.gitignore`, and optionally install `/featctl` Skill Pack |
| `featctl new <id>` | Scaffold `.featctl/<id>/outcome.md` (`--tier`, `--flag`, `--title`), optionally create an isolated Git worktree (`--worktree`), and surface `.featctl/memory.md` learnings |
| `featctl preview <id>` | Validate `outcome.md`, launch/record Ephemeral Live Preview with Feature Flag env injection & `smoke_command` verification, and capture human sign-off (`--approve`) |
| `featctl bundle <id>` | Compute effective Risk Tier (`--explain` for matched rules), run env-aware / `--scoped` L1–L4 funnel, build the `INV-XX` coverage matrix, and emit `evidence-bundle.json` |
| `featctl ship <id>` | Verify `HEAD` matches bundle, check all risk-tier gates, smoke status & Privacy Scan, and create/update a Draft Pull Request (`--dry-run` to preview) |
| `featctl learn [id]` | Record privacy-scanned, deduplicated repository learnings into `.featctl/memory.md` (`--note`, `--category`, `--list`) so future `featctl new` runs inherit them |

## v0.3.0 Highlights

- **Worktree-First & Untracked-Aware Risk Classification**: `featctl new <id> --worktree` isolates feature work from dirty branches, and `git_changed_files` inspects committed, staged, unstaged, and untracked files (excluding `.featctl/`) so new files in sensitive paths never slip through as `tier_1`.
- **Executable Live Preview**: Configure `preview.smoke_command` and `preview.env` in `.featctl.toml` (or pass `--smoke-command` / `--env KEY=VAL`). `featctl preview` automatically injects the `outcome.md` Feature Flag (`<FLAG>=1`) and `FEATCTL_PREVIEW_URL`.
- **Executable Invariants Matrix**: Tag invariants in `outcome.md` with `[INV-01]` (auto-numbered if omitted) and reference those IDs in your repository tests. `featctl bundle` builds `invariant_matrix` and renders a coverage table in the PR Decision View.
- **Env-Aware & Scoped Verification**: Declare `l1_requires_env` / `l2_requires_env` / `l3_requires_env` so missing cloud secrets report `skipped_env` locally while failing strictly in CI (`CI=true`), and map changed path globs via `[verification.scoped_test_map]` for fast `featctl bundle --scoped` runs (Tier 3 still requires full L2).
- **Transparent Diagnostics & Flexible Markdown**: Run `featctl bundle <id> --explain` to inspect exact risk classification reasons, and write `outcome.md` with either plain or numbered headings (`## 1. Outcome`).
- **Repository Knowledge Loop**: `featctl learn` stores sanitized, deduplicated lessons in `.featctl/memory.md` and automatically surfaces them when starting the next feature.

## Risk Tiers

| Tier | Trigger | Required Ship Gates |
| :--- | :--- | :--- |
| **Tier 1** (`tier_1`) | Additive / reversible low-risk changes | All configured L1–L4 checks pass |
| **Tier 2** (`tier_2`) | Touches `tier2_paths` (e.g. `migrations/**`, `api/schema/**`) or escalated in `outcome.md` | L1–L4 pass + Human Live Preview `--approve` (and passing `smoke_check` if run) + Independent Product Checker `--checker-approve` + Mutation kill-rate gate |
| **Tier 3** (`tier_3`) | Touches `tier3_paths` (e.g. `src/ledger/**`, `src/auth/**`) or escalated in `outcome.md` | All Tier 2 gates + Full (non-scoped) L2 invariant/property tests must be configured and passing |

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
