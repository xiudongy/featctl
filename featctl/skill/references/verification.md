# Choosing a discriminating check

Pick the cheapest observation that will fail for the plausible defect. Combine techniques when they cover different failure modes. These are choices, independent of CLI layer numbers. Use the repository's budgets, fixtures and runners.

| Signal | Technique | Experiment and observation |
| --- | --- | --- |
| Pure rules, money, thresholds | Unit + Mutation | Test below, at and above the threshold. Include positive/negative ties such as ±0.005, scale, absent, null, zero and exceptions when relevant. Use agreed examples. Inspect surviving mutations on high-impact branches. |
| Persistence, transactions, caching | Integration | Use the real DB or cache. Read committed values from a second connection. Verify rollback leaves no writes. Inspect stored representation without publishing sensitive data. Compare cold and warm query counts for 1 vs N. |
| Entry point or user journey | End-to-End | Use the real Submit, Retry or Cancel path. Reload in a new session. Compare visible state with persistence, accepted outbound events and expected absence of side effects. Explicitly distinguish an injected error from unexpected failures. |
| Broad input space or event sequences | Property | State assumptions and a property such as conservation or idempotence. Partition generators, record seed and rounds, shrink failing examples and commit the smallest regression. Use short PR runs and deeper scheduled jobs where available. |
| Migration, refactor, tenant compatibility | Differential | Isolate baseline and candidate processes. Record source revisions, same customer matrix and allowed differences. Compare status, trace, writes and sink events. Parity can preserve an old defect, so check changed behavior independently. |
| Dangerous interleavings | TLA+ | Reuse relevant models where practical. State atomic steps, bounds, fairness and assumptions. Replay a counterexample against real transactions with controlled synchronization. A model result covers only the model. |
| Runtime types, dependencies, architecture | Quality & TS | Reuse CI checks for Runtime Schema, new unsafe assertions, same-path complexity changes and dependency/image scans. |

## Two example decisions

- **Empty state copy.** Reuse a browser test with the same empty list before and after applying a filter. Assert mutually exclusive prompts. A separate mock, model and mutation run add little.
- **Retry vs Cancel.** Clarify when cancellation can still succeed. Lose an acknowledgement after receiver acceptance and replay after restart. Count acceptances by stable business key separately from delivery attempts. Force both orderings with synchronization points. After successful cancellation, drain work and verify zero receiver requests. If the external receiver cannot deduplicate or expose the outcome, state exactly which guarantee is unobservable.

## Optional runner output

A repository command can print one JSON object on its final stdout line. Preserve nonzero exits for mandatory failures. Use case-specific observations. A local artifact is relative to the feature directory and must be a nonempty regular file under `artifacts/`.

```json
{"checks":[{"inv":"INV-01","case":"lost_ack","status":"pass","observed":"2 attempts, 1 acceptance","artifact":"artifacts/retry.json"}]}
```

Without this format, use the original report and provide an Agent assessment. Never invent a passing row to fill a table.
