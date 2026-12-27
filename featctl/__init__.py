"""featctl: Outcome & Preview-First, risk-tiered Feature Delivery Harness."""

__all__ = ["FeatctlError", "__version__"]
__version__ = "0.3.0"


class FeatctlError(Exception):
    """Expected operational or policy failure with an actionable message."""
