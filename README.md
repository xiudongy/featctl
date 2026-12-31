# featctl

[中文](README.zh-CN.md) · [Technical Design](docs/TECH-DESIGN.md) · [v0.5 Design Rationale (中文)](docs/featctl-v0.5.zh-CN.md)

**Agree on the goal first. Build cleanly. Get an independent review. Open a Draft PR with proof.**

**featctl** gives your coding agent (Claude Code, Codex, or Antigravity) a dependable way to ship features — so you stop babysitting AI edits, catching hidden bugs late, or discovering merge conflicts right when you open a PR.

## Why use featctl?

When you ask an AI agent to build a feature directly, four things tend to go wrong:

1. **It builds the wrong thing.** The agent jumps straight into code and touches 30 files before you both agree on what "done" means.
2. **It grades its own homework.** The same session that wrote the code reviews it too, rationalizing away edge cases and subtle bugs.
3. **"Tests passed" isn't proof.** It's hard to tell whether real tests ran or which requirements were actually verified.
4. **Last-minute merge surprises.** You only find out the branch was stale — or collided with someone else's database migration — after pushing.

**featctl** solves this with a simple four-step workflow where you stay in control of the decisions, and the agent handles the heavy lifting.

## How it works

You only need to step in twice: once to approve the plan, and once to review the final Draft PR.

1. **Align on what "done" looks like**
   Start a conversation with `/featctl <TASK-ID>` and describe what you want. Before editing any code, the agent writes a short, plain-language checklist (what should work, what must never break, what is out of scope, and how to verify it — plus an optional UI mockup for visual changes). **Nothing gets coded until you say go.**
2. **Build from a clean, up-to-date workspace**
   Once you approve, the agent automatically starts from the latest main branch in a clean isolated folder so it won't disturb your current work, writes the code, and adds tests tied to your checklist.
3. **Get a truly independent review**
   Before publishing, featctl hands the code changes and checklist to a **fresh reviewer** that has never seen the build conversation and can't read the builder's excuses. If it finds a bug, it sends the work back for fixes; follow-up rounds only re-check what changed, saving both time and tokens.
4. **Pre-check and open a Draft PR**
   featctl runs your project's tests, checks ahead of time for merge conflicts and duplicate database migration numbers, and opens a **Draft PR** summarizing every requirement's test result, screenshots (if UI changed), and review status. **It never merges automatically.**

## Get started in 3 minutes

### 1. Install and initialize your project

Requires macOS or Linux, Python 3.12+, and Git (2.38+ recommended). To publish Draft PRs remotely, sign in with `gh` (GitHub) or `glab` (GitLab).

```bash
uv tool install git+https://github.com/xiudongy/featctl.git
cd /path/to/your/project
featctl init --runtime codex --forge github
```

- Replace `codex` with `claude` or `antigravity`, depending on the tool you use.
- Want to try everything offline first? Use `--forge local`.

### 2. Add your project's test command

Open the generated `.featctl.toml`, add the command your repo already uses to run tests, and commit the setup files:

```toml
[verification]
l1_command = "pytest"   # or "npm test", "go test ./...", etc.
```

*(If you skip configuring tests for now, featctl still works — and will clearly warn you on non-trivial changes that no automated tests were configured.)*

### 3. Ask your agent to build a feature

In your AI coding tool, just type something like:

> `/featctl EXPORT-7 Make timed-out exports safely retry after a worker restart, without delivering duplicate data.`

The agent starts by drafting a short plan in `.featctl/EXPORT-7/outcome.md`:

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

Read it over, tell the agent what to adjust (or say "looks good, go ahead"), and let it take care of building, testing, independent review, and opening the Draft PR.

## What you get out of the box

- **Clear agreement before coding** — No more surprise rewrites; meaningful changes require your explicit sign-off on the goal first.
- **No self-grading** — Code is reviewed in isolation without the builder's narrative. Any unresolved rejection blocks publishing.
- **Fewer merge headaches** — New work starts from the latest remote branch, and pre-flight checks catch merge conflicts and duplicate migration numbers before a PR is opened.
- **Readable proof on every PR** — Each Draft PR clearly shows what was verified, what wasn't configured, and what the independent reviewer concluded.
- **You always control the merge button** — featctl only creates Draft PRs and is hard-wired to never auto-merge.

## FAQ

**Do I have to memorize CLI commands?**
No. After running `featctl init` once in your repo, you just talk to your agent with `/featctl ...`. The agent runs the underlying CLI commands automatically.

**How do I upgrade to a newer version?**
Run `uv tool install --force git+https://github.com/xiudongy/featctl.git`, then run `featctl init --runtime <your-tool>` inside your repo to refresh the Skill. Omitting `--force` on `init` keeps your existing `.featctl.toml`.

**Can I require independent review approval before opening any Draft PR?**
By default, an active rejection always blocks publishing. If you want to make a passing review strictly required before every Draft PR, set `enforce = true` under `[checker]` in `.featctl.toml`.

**Upgrading from v0.4?**
Your existing `.featctl.toml` and in-flight approvals keep working; just regenerate any old bundles.

## For developers & contributors

- Full CLI reference, gate rules, and architecture: [Technical Design](docs/TECH-DESIGN.md) and [Verification Guide](featctl/skill/references/verification.md).
- Run tests locally: `python3 -m unittest discover -s tests -v`.
- Lint, type checks, and contribution guidelines: [Contributing](CONTRIBUTING.md).

[MIT License](LICENSE)
