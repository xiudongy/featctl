"""featctl v2: Outcome & Preview-First Feature Delivery Harness."""

__all__ = ["__version__", "FeatctlError"]
__version__ = "0.2.0"


class FeatctlError(Exception):
    """Expected operational or validation error surfaced cleanly by the CLI."""
