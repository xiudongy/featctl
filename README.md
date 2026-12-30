# featctl

[中文](README.zh-CN.md) · [Technical design](docs/TECH-DESIGN.md) · [v0.5 design rationale (中文)](docs/featctl-v0.5.zh-CN.md)

**Define success. Design verification. Build autonomously. Ship with evidence.**

featctl pairs a six-command Python CLI with a Skill for Claude Code, Codex and Antigravity. The Skill tells the agent how to identify the most consequential failure and design a check before coding. The CLI runs repository commands and ties the evidence to the commit. Humans approve the intended behavior in natural language. Publishing creates a draft and never merges it.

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
# Implement, test and commit. Push the verified branch before remote publication.
featctl bundle EXPORT-7 --explain --summary "Receiver accepted once. Reload pending CI."
featctl ship EXPORT-7 --dry-run
featctl ship EXPORT-7
featctl learn EXPORT-7 --note "Use receiver acceptance counts, not send attempts."
```

- `preview --stage live` can run a configured smoke check. Live approval cannot replace a new design approval.
- `bundle --scoped` supports fast iteration. Dirty runs are diagnostic only, including with `--committed-only`. Bundle again from a clean final commit. Inspect `ready_to_ship` and `blockers` even if the command succeeds.
- `ship` checks the local inputs and attachments again. Actual remote publication also checks the pushed branch and target. A draft can start CI. It does not certify business acceptance.
- v0.4 users can keep their TOML and in-flight approvals. Rebuild old bundles. Legacy approvals are labeled until the next design confirmation.

See the [runner protocol and publishing rules](docs/TECH-DESIGN.md) and [verification guide](featctl/skill/references/verification.md). Run `python3 -m unittest discover -s tests -v` locally. See [Contributing](CONTRIBUTING.md) for lint and type checks.

[MIT License](LICENSE)
