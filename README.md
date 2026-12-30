# featctl

[中文](README.zh-CN.md) · [Technical design](docs/TECH-DESIGN.md) · [v0.5 design rationale (中文)](docs/featctl-v0.5.zh-CN.md)

**Define success. Design verification. Build cleanly. Audit independently. Ship with evidence.**

featctl pairs a seven-command Python CLI with a Skill for Claude Code, Codex and Antigravity. The Skill separates Designer, Builder, and Independent Checker: the Builder implements and tests against a pre-agreed verification plan, while an independent Checker audits the committed diff without seeing the Builder's rationale. Humans approve the intended behavior in natural language. Publishing creates a draft and never merges it.

## Start

Requirements are Python 3.12+, Git, Bash and macOS or Linux. There are no third-party runtime dependencies. Remote publication requires authenticated `gh` or `glab` and an `origin` remote.

```bash
uv tool install git+https://github.com/xiudongy/featctl.git
cd /path/to/your/project
featctl init --runtime codex --forge github
```

Choose `claude`, `codex` or `antigravity`. Use `--forge local` for an offline draft receipt. Edit the generated `.featctl.toml` to run the repository's own tests. Review and commit the setup files before branching. After an upgrade, repeat `init --runtime …` to refresh the installed Skill. Omit `--force` to keep your configuration.

Ask the agent to use `/featctl EXPORT-7` with the intended outcome. It writes a short `.featctl/EXPORT-7/outcome.md` and discusses the behavior and evidence with you. A UI mock is optional. An API change can use Markdown alone.

```markdown
# EXPORT-7: Retry exports
## Outcome
- A timed-out export can finish after a worker restart.
## Invariants
- [INV-01] Each export ID reaches the receiver at most once.
## Non-Goals
- No changes to export formatting.
## Verification
- [INV-01] Drop the first acknowledgement and replay. Expect one accepted event at the controlled receiver even after multiple attempts.
```

## CLI workflow for agents

```bash
featctl new EXPORT-7 --tier 2        # from a feature branch, or use --worktree and enter it
# Complete outcome.md and obtain explicit human confirmation before recording approval.
featctl preview EXPORT-7 --stage design --approve
# Implement, test and commit on a clean worktree.
featctl check EXPORT-7               # run [checker].command in a detached worktree at HEAD
# Or without [checker].command: emit a Builder-rationale-free pack for a fresh Checker session:
# featctl check EXPORT-7 --pack
# featctl check EXPORT-7 --result-file verdict.json --pack-sha <sha>
# Push the verified branch before remote publication.
featctl bundle EXPORT-7 --explain --summary "Receiver accepted once. Reload pending CI."
featctl ship EXPORT-7 --dry-run
featctl ship EXPORT-7
featctl learn EXPORT-7 --note "Use receiver acceptance counts, not send attempts."
```

- `check` enforces Builder/Checker separation: it builds a deterministic, Builder-rationale-free review pack (`checker-pack.json`, `checker-diff.patch`, `checker-prompt.md`), optionally executes `[checker].command` in a temporary read-only detached git worktree at `HEAD`, and binds the structured verdict (`approve` or `request_changes`, executed `checks_run`, and `findings`) to the exact commit and approved inputs. Tier 2/3 changes and edits to `protected_invariant_paths` require independent Checker approval; `request_changes` blocks all tiers until fixed and re-checked on a new commit.
- `preview --stage live` can run a configured smoke check. Live approval cannot replace a new design approval.
- `bundle --scoped` supports fast iteration. Dirty runs are diagnostic only, including with `--committed-only`. Bundle again from a clean final commit. Inspect `ready_to_ship` and `blockers` even if the command succeeds.
- `ship` checks the local inputs and attachments again. Actual remote publication also checks the pushed branch and target. A draft can start CI. It does not certify business acceptance.
- v0.4 users can keep their TOML and in-flight approvals. Rebuild old bundles. Legacy approvals are labeled until the next design confirmation.

See the [runner protocol and publishing rules](docs/TECH-DESIGN.md) and [verification guide](featctl/skill/references/verification.md). Run `python3 -m unittest discover -s tests -v` locally. See [Contributing](CONTRIBUTING.md) for lint and type checks.

[MIT License](LICENSE)
