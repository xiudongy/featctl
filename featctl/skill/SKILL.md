---
name: featctl
description: Design-First & Visual-Evidence Feature Delivery Harness for coding agents.
---

# /featctl <feature-id>

Run every command from the primary repository checkout (or an isolated `.featctl/worktrees/<id>` worktree).

## Responsibility Boundary (Code vs. Skill)

| Layer | Owns | Does NOT Own |
| :--- | :--- | :--- |
| **`featctl` CLI (Python Code)** | Deterministic state (`outcome.md`, `preview.json`, `evidence-bundle.json`), risk classification, running repo test commands, scanning `.featctl/<id>/artifacts/` for screenshots/videos, minimal ship gates, privacy scan, Draft PR rendering. | Conversational design interviews, generating Mock HTML, driving browsers, or enforcing extra manual approvals beyond Design Approval. |
| **`/featctl` Skill (Agent Behavior)** | Authoring standalone interactive `design-mock.html`, running the **Grill-Me Design Loop** in natural language, writing production code & `[INV-XX]` tests, and capturing real screenshots/videos via `Playwright` + `chrome-devtools-mcp`. | Inventing unverified claims or self-approving design without explicit human confirmation. |

## 5-Step Loop

1. **Scaffold & Isolate (`featctl new`)**:
   Start with `featctl new <id> --tier <1|2|3> --flag <FLAG_NAME> --worktree` (omit `--flag` if not needed). Fill `.featctl/<id>/outcome.md` with concrete Outcomes, `[INV-XX]` Invariants, and Non-Goals, and honor surfaced `.featctl/memory.md` learnings.

2. **Design Alignment Loop (`roles/designer.md` — Sole Human Approval Gate)**:
   Load `roles/designer.md` before writing production code.
   - Generate a standalone, clickable `.featctl/<id>/design-mock.html` (with state toggles: Normal / Empty / Loading / Error).
   - Run the **Grill-Me Loop** in natural language: ask 1–3 concrete option branches with a clear recommendation per round, update `design-mock.html` and `outcome.md` after each answer, and snapshot each round with `featctl preview <id> --stage design --note "<decision>"`.
   - **Human never types CLI flags**: only after the human explicitly approves in natural language (e.g., "可以了 / 就按这个做 / Approve"), run `featctl preview <id> --stage design --approve --approver human:<name>`.

3. **Build (`roles/builder.md`)**:
   Load `roles/builder.md` to implement the approved design in clean, reversible code and tag repository-native tests with `[INV-XX]` IDs.

4. **Verify & Collect Visual Evidence (`Playwright` + `chrome-devtools-mcp` → `featctl bundle`)**:
   - Run browser verification inside Claude Code / Codex / agy combining **`Playwright`** (repeatable E2E user flows + `.webm` video or key-step screenshots) and **`chrome-devtools-mcp`** (live Console/Network/DOM inspection + screenshots).
   - Save screenshots (`.png`/`.jpg`/`.webp`) or videos (`.webm`/`.mp4`) into `.featctl/<id>/artifacts/`.
   - Run `featctl bundle <id> --explain` (add `--scoped` for fast inner-loop L2 on Tier 1/2) to verify tests, build the Invariant Coverage Matrix, hash visual artifacts, and emit `.featctl/<id>/evidence-bundle.json`.

5. **Ship & Learn (`featctl ship` / `featctl learn`)**:
   Run `featctl ship <id> --dry-run` then `featctl ship <id>` to publish the Draft PR Decision View (never auto-merge). No extra manual CLI approval is required — the human reviews the visual and test evidence directly on the PR. Record durable repo gotchas with `featctl learn <id> --note "..."`.
