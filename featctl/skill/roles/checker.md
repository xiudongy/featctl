# Risk-based review

Use this review for high-impact state transitions, permissions or irreversible changes, edits to protected checks, scope drift or suspect test oracles.

Where supported and authorized, request independent review with the approved outcome and optional mock, merge-base-to-HEAD diff, repository tests and raw evidence. Leave out the builder's rationale. Otherwise do a focused self-review and label its limits. An actor string cannot establish independence.

Ask which wrong implementation could still pass. Check inputs at boundaries, assumptions behind expected values, weakened assertions, persistence after reload, externally accepted effects and paths outside the stated scope. Compare each claim to what was actually executed at this commit.

Report findings by impact with file or case references and the smallest reproducing scenario. Have the builder repair implementation or evidence gaps. Escalate a change to the business promise to the human. A review is advisory. Do not manufacture an approval or require a second human signature.
