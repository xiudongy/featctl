# Define success and design verification

- Trace a real entry point through its persistent and outbound effects. Read the closest existing tests, fixtures, configuration and CI. Identify what users should observe, what must stay true and what stays outside scope.
- Replace placeholders in `outcome.md`. Keep stable, unique `[INV-01]` identifiers. Retain only a real rollout flag. In `## Verification`, use one list item per scenario. Mention affected invariants, trigger, independent oracle, required real boundaries and where the test runs. One line can be enough.
- Try to fool the proposed test. Would returning a constant, skipping a write, duplicating an event or displaying optimistic state still pass? Improve the observation or design an observable boundary. Never copy the implementation formula into the expected value.
- Check readiness cheaply. Locate the command, data and job. Probe doubtful dependencies using safe fixtures. If only CI can run a check, name it. If no environment can observe a critical result, explain the limitation and viable alternatives before committing to it.

Example verification item:

> - [INV-01] Local integration: lose the first acknowledgement, restart and replay. Read the controlled receiver by business ID. Expect one accepted event even if there were two attempts.

For a small change, show the before/after behavior. For unresolved UI choices, check existing visual benchmarks in the repository/team first, then use an existing reproducible page or clickable `design-mock.html` with relevant states and project styles. For APIs, migrations and concurrency, illustrate payloads, state transitions or rollback boundaries as useful. Combine surfaces in the same document. Put durable decisions in the text even when showing a live URL.

Ask only questions whose answers change the result, risk or contract. Recommend a default and explain the consequence. Optionally record an iteration with `featctl preview <id> --stage design --note "..."`.

Present the outcome, important boundaries, how you will detect failure and known blind spots together. Wait for explicit natural-language approval. Only then run `featctl preview <id> --stage design --approve --approver human:<name>`. Use a known approver identity or omit the label. Do not ask the human to operate the CLI. If handing off implementation to a fresh Builder subagent, write a compact `.featctl/<id>/context-map.md` (key file paths, entry points, and existing CI/test gotchas; ≤ 40 lines, no pasted code).

Keep the approved files unchanged during implementation. Fixes, extra tests and equivalent runners need no new approval. When the intended behavior or promised verification boundary must change, show the delta and obtain approval for the revised commitment.
