# Build and verify (Builder role)

1. Read the approved outcome and any mock. Check whether each proposed scenario actually distinguishes the wrong behavior from the intended one. Start with a failing example where practical. Put lasting tests, fixtures and minimized regressions in the repository.
2. Implement the smallest reversible change. Honor non-goals and real rollout flags. Run focused checks during iteration. Use `bundle --scoped` when appropriate. Never substitute mocks for promised real boundaries, weaken assertions or lower the risk tier to get a green run.
3. Exercise the actual implementation. For UI flows check the route, visible state, reload and relevant side effects. Inspect unexpected console/network failures. Use available browser tooling to capture meaningful states under `.featctl/<id>/artifacts/`. Reuse real runner captures, discard stale evidence from the assessment and keep private data out. Do not rely on file existence to establish success.
4. Review the actual diff against the approved intent. Repair drift. For an unresolved business decision, follow the designer instructions. Keep execution notes outside the approved files.
5. Commit your final work on a clean worktree, then hand off to the independent Checker:
   - Run `featctl check <id>` if `[checker].command` is configured, or `featctl check <id> --pack` to hand off `.featctl/<id>/checker-prompt.md` and `checker-diff.patch` to a fresh Checker session.
   - **Strict boundary**: the Builder MUST NOT write `checker-review.json`, forge a Checker actor, or pass `--verdict approve` on its own behalf.
   - If the Checker returns `request_changes`, fix every P0/P1 finding with a regression test, commit, and re-run `featctl check <id>` on the new commit.
6. Run `featctl bundle <id> --explain` on the Checker-approved clean commit, review the test report for skips or failed assertions, and inspect `featctl ship <id> --dry-run`. Before remote publication, ensure the verified branch and commit have been pushed within authorization. Follow CI results. Record durable lessons with `featctl learn <id> --note "..."` when warranted.
