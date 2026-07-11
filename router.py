"""Track A vs Track B decision.

Track A (protocol path: ACP / AP2 / x402 with delegated payment tokens) is owned by
the payments teammate. This file is the seam: probe for protocol support, and if none,
fall through to Track B (the browser harness) — which is the focus of this repo.
"""


def choose_track(url):
    """Return 'A' if the merchant advertises an agent-commerce protocol, else 'B'.

    Placeholder probe. Real implementation would check for:
      - ACP: a well-known product feed / agentic-checkout endpoint
      - AP2: agent-payments manifest
      - x402: an HTTP 402 response with PAYMENT-REQUIRED headers
    Until the payments side lands, always route to the browser harness.
    """
    # TODO(payments teammate): implement protocol capability probe here.
    return "B"
