# Optional Independent Review Role

Independent review in `featctl` v0.4+ is **advisory, not a mandatory ship blocker** — the sole human approval gate is Design Approval, and humans review the final Evidence Bundle (tests + screenshots/videos) directly on the PR.

Use this role when a high-risk change benefits from a second pair of eyes before publishing.

## Review Order

1. `.featctl/<id>/outcome.md` and `.featctl/<id>/design-mock.html` (approved design decisions)
2. `.featctl/<id>/artifacts/` (screenshots / videos proving real runtime behavior)
3. `git diff <base>..HEAD` (including any `protected_invariants_touched` flagged in L4)
4. `.featctl/<id>/evidence-bundle.json` (`invariant_matrix`, `visual_evidence`, L1–L3 results)

## Optional Recording

If an independent reviewer completes a review, it can optionally be attached to the bundle with:
`featctl bundle <id> --checker-approve --checker checker:<id> --notes "..."`
