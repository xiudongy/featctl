# featctl Website Localization Brief

Translate `site/content/en.json` into the target locale while preserving every key, structure, and v0.8.0 technical fact.

## Voice and Tone

- Direct, concrete, technical-but-approachable. Avoid marketing hype or vague claims.
- Honest about product and demo boundaries: the interactive example is a local simulation with no AI calls; `featctl` only opens Draft PRs and never auto-merges.
- Prefer short, plain verbs and everyday engineering phrasing over literal word-for-word translation.

## Required v0.8.0 Facts

Never alter or soften these facts:

- `[checker].enforce` defaults to `false`.
- Any unresolved `request_changes` verdict on the current commit (including stale pack drift on the same `HEAD`) always blocks `featctl ship` at any risk tier.
- `forge.auto_merge = "off"` is locked; `featctl` only creates Draft PRs and never auto-merges.
- `0` Python runtime dependencies.
- Requirements: `Python 3.12+`, `macOS` or `Linux`, `Git`, `Bash`, `uv`.
- Current release: `v0.8.0`, `MIT` license.

## Untranslatable Tokens

Keep these exact CLI commands, flags, config keys, filenames, identifiers, and product names verbatim wherever they appear in `en.json`:

- Commands and flags: `featctl`, `featctl init`, `--force`, `/featctl TASK-7`, `featctl preview TASK-7 --stage design --approve`, `featctl ship`, `featctl check TASK-7 --pack`, `--result-file`, `featctl bundle TASK-7 --explain`, `featctl ship TASK-7 --dry-run`
- Config keys and values: `forge.provider`, `local` (as config value in `setup.step2.preserveNote`), `[checker].enforce`, `request_changes`, `protected_invariant_paths`, `[checker].command`, `ready_to_ship`, `blockers`, `forge.auto_merge`
- Filenames and workflow terms: `.featctl.toml`, `outcome.md`, `design-mock.html`, `Tier 2`, `HEAD`
- Environment and release tokens: `v0.8.0`, `Python 3.12+`, `macOS`, `Linux`, `Git`, `Bash`, `uv`, `MIT`, `GitHub`, `gh`, `glab`

Keys permitted to remain identical to `en.json`: `nav.github`, `preview.phases.checkA.note`, `how.cards.designer.eyebrow`, `how.cards.builder.eyebrow`, `how.cards.checker.eyebrow`. All other strings longer than 4 characters must be localized (including `nav.setup`, `nav.mobileSetup`, and `preview.reset`).

## Script, Punctuation, and Length Rules

- Do not use em dashes (`—`). Use native punctuation, commas, periods, or middots (`·`).
- `zh-hant`: Traditional Chinese (Taiwan/Hong Kong technical conventions); must contain zero Simplified-only characters.
- `fr`: Follow standard French typography (guillemets or native phrasing, proper spacing around punctuation where appropriate).
- `de` and `ru`: Keep navigation labels, button text, task labels, and headings concise so narrow viewports (`320px`–`390px`) and `200%` zoom stay clean without crowding.
- `pt`: Use Brazilian Portuguese (`pt-BR`).
- `ja` and `ko`: Use natural technical phrasing and native punctuation; keep counters (`counterSuffix`, `visibleSuffix`) grammatically natural immediately after a number.
- `meta.title`: Must start with `featctl · ` and be `<= 75` characters.
- `meta.description`: `<= 90` characters for `zh`, `zh-hant`, `ja`, and `ko`; `<= 160` characters for `en`, `de`, `fr`, `es`, `pt`, and `ru`.

## Validation

Run `node site/scripts/l10n.mjs <locale>` after translating to verify key parity, protected tokens, script rules, punctuation, and metadata limits.
