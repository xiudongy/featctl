"""Allow running `python -m featctl`."""

from featctl.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
