# Contributing to featctl

Thank you for your interest in contributing to `featctl`.

## Design Guardrails

1. **Zero Runtime Dependencies**: Keep `dependencies = []` in `pyproject.toml`. Use only the Python 3.12+ standard library inside `featctl/`.
2. **Keep the Harness Thin**: Avoid turning `featctl` into a heavy local workflow database or static shell parser. Prefer repository-native verification and Continuous Integration guardrails.
3. **Never Auto-Merge**: `forge.auto_merge = "off"` is a hard invariant.
4. **Test Everything**: Add unit tests under `tests/` using standard `unittest` (compatible with both `python3 -m unittest` and `pytest`).

## Local Verification

```bash
python3 -m unittest discover -s tests -v
ruff check featctl tests
pyright
```
