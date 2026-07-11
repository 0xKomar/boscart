"""Consent / policy engine — the 'user stays in control' core.

Decides, for a proposal, whether the agent may pay autonomously or must ask the
user out-of-tab. Rules: per-transaction, per-merchant, and daily spending limits,
plus an optional category allowlist. Within all limits -> auto; over any -> ask;
disallowed category -> deny.
"""
from dataclasses import dataclass
from typing import Optional

from .models import Proposal, Decision


@dataclass
class Policy:
    per_tx_limit: float = 150.0          # auto-approve single purchases up to here
    per_merchant_limit: float = 1000.0   # cumulative, per merchant
    daily_limit: float = 1500.0          # cumulative, per day
    allowed_categories: Optional[list] = None   # None = all categories allowed
    currency: str = "PLN"


class PolicyEngine:
    def __init__(self, policy: Policy):
        self.policy = policy
        self._spent_today = 0.0
        self._spent_by_merchant: dict[str, float] = {}

    def evaluate(self, proposal: Proposal) -> Decision:
        p = self.policy
        if (p.allowed_categories is not None and proposal.category
                and proposal.category not in p.allowed_categories):
            return Decision("deny", [f"category '{proposal.category}' is not allowed"])

        reasons = []
        if proposal.total > p.per_tx_limit:
            reasons.append(
                f"{proposal.total} {proposal.currency} exceeds the "
                f"{p.per_tx_limit} auto-approve limit per purchase")
        merch = self._spent_by_merchant.get(proposal.merchant, 0.0)
        if merch + proposal.total > p.per_merchant_limit:
            reasons.append(
                f"would exceed the {p.per_merchant_limit} limit at {proposal.merchant}")
        if self._spent_today + proposal.total > p.daily_limit:
            reasons.append(f"would exceed the {p.daily_limit} daily limit")

        if reasons:
            return Decision("needs_approval", reasons)
        return Decision("auto", [
            f"within limits (≤{p.per_tx_limit}/purchase, "
            f"≤{p.per_merchant_limit}/merchant, ≤{p.daily_limit}/day)"])

    def record_spend(self, proposal: Proposal):
        """Call after a successful charge so cumulative limits stay accurate."""
        self._spent_today += proposal.total
        self._spent_by_merchant[proposal.merchant] = (
            self._spent_by_merchant.get(proposal.merchant, 0.0) + proposal.total)
