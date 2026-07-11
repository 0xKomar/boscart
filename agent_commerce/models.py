"""Domain objects for the transaction layer.

Plain dataclasses so they serialize cleanly over the tool/API seam. Money is a
float in a single `currency` (PLN for the demo); a real build would use minor
units + Decimal, but that's not where the hackathon points are.
"""
from dataclasses import dataclass, field
from typing import Optional
import time


@dataclass
class Offer:
    """A product offer discovered in the research step (e.g. from pepper.pl)."""
    id: str
    title: str
    url: str                       # the deal/listing page
    price: Optional[float] = None  # best-effort, normalized to PLN
    currency: str = "PLN"
    merchant: Optional[str] = None
    merchant_url: Optional[str] = None  # live product page, once resolved


@dataclass
class LineItem:
    title: str
    qty: int
    unit_price: float
    currency: str = "PLN"

    @property
    def subtotal(self) -> float:
        return round(self.qty * self.unit_price, 2)


@dataclass
class Proposal:
    """The structured checkout proposal the agent produces after research.
    This is the object the user approves — the 'what the user agreed to'."""
    id: str
    merchant: str
    items: list[LineItem]
    total: float
    currency: str = "PLN"
    delivery: Optional[str] = None       # e.g. "arrives Wed, free"
    returns: Optional[str] = None        # e.g. "30-day free returns"
    offer_url: Optional[str] = None
    category: Optional[str] = None       # for category policy rules
    created_at: float = field(default_factory=time.time)


@dataclass
class Decision:
    """Output of the policy engine for a proposal."""
    outcome: str                          # "auto" | "needs_approval" | "deny"
    reasons: list[str] = field(default_factory=list)


@dataclass
class Approval:
    """Result of asking the user (out of tab) to approve a proposal."""
    proposal_id: str
    approved: bool
    channel: str                          # "console" | "telegram" | ...
    note: Optional[str] = None
    decided_at: float = field(default_factory=time.time)


@dataclass
class Receipt:
    """Signed-ish record of a completed payment."""
    id: str
    proposal_id: str
    merchant: str
    total: float
    currency: str
    rail: str                             # "x402-mock" | "x402" | "stripe-test" ...
    settlement_ref: str                   # tx hash / payment_intent id
    created_at: float = field(default_factory=time.time)


@dataclass
class Order:
    id: str
    proposal_id: str
    receipt_id: str
    merchant: str
    status: str = "confirmed"             # confirmed|shipped|delivered|cancelled|returned
    created_at: float = field(default_factory=time.time)


@dataclass
class AuditEvent:
    """One immutable step in the proposed -> approved -> charged -> ordered trail."""
    kind: str                             # proposed|approval_requested|approved|
                                          # denied|charged|order_created|cancelled|returned
    detail: dict = field(default_factory=dict)
    ts: float = field(default_factory=time.time)
