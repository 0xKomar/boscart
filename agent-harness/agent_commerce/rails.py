"""Pluggable rails: how we ask the user (ApprovalChannel) and how we pay
(PaymentRail). Both are interfaces with mock implementations so the whole flow
runs with zero external setup; the real versions (Telegram, x402 on Base Sepolia,
Stripe test) are drop-in swaps that implement the same method.
"""
import hashlib
import uuid

from .models import Approval, Proposal, Receipt


class PaymentNeedsAuthentication(Exception):
    """The rail needs the user to re-authenticate (e.g. 3-D Secure on an
    off_session charge). The agent must pause and hand off — it cannot omit it."""
    def __init__(self, payment_intent_id):
        super().__init__(f"payment {payment_intent_id} needs user authentication (3-D Secure)")
        self.payment_intent_id = payment_intent_id


def render_proposal_message(proposal: Proposal, reasons=None) -> str:
    """How the checkout proposal appears as an out-of-tab message (WhatsApp/Telegram)."""
    lines = ["  ┌─ Boski needs your ok ─────────────────────────",
             f"  │ Buy from {proposal.merchant}?"]
    for li in proposal.items:
        lines.append(f"  │  • {li.qty}× {li.title[:46]}   {li.unit_price} {li.currency}")
    lines.append(f"  │ Total: {proposal.total} {proposal.currency}")
    if proposal.delivery:
        lines.append(f"  │ Delivery: {proposal.delivery}")
    if proposal.returns:
        lines.append(f"  │ Returns:  {proposal.returns}")
    if reasons:
        lines.append(f"  │ why you: {'; '.join(reasons)}")
    lines.append("  │ [ Approve ]   [ Deny ]")
    lines.append("  └───────────────────────────────────────────────")
    return "\n".join(lines)


# ---- approval channel -------------------------------------------------------
class ApprovalChannel:
    name = "base"

    def request(self, proposal: Proposal, reasons) -> Approval:
        raise NotImplementedError


class ConsoleApproval(ApprovalChannel):
    """Renders the proposal as it would appear out-of-tab and records the decision.
    `decision`: True/False scripts it (demo / non-tty); None prompts on stdin.
    The real Telegram channel implements the same request() with inline buttons."""
    name = "console"

    def __init__(self, decision=None):
        self.decision = decision

    def request(self, proposal, reasons):
        print(render_proposal_message(proposal, reasons))
        if self.decision is None:
            approved = input("     your reply [approve/deny]: ").strip().lower() in ("approve", "y", "yes")
        else:
            approved = self.decision
            print(f"     ← user replied: {'APPROVE' if approved else 'DENY'}")
        return Approval(proposal.id, approved, self.name,
                        note="approved out-of-tab" if approved else "denied out-of-tab")


# ---- payment rail -----------------------------------------------------------
class PaymentRail:
    name = "base"

    def pay(self, proposal: Proposal) -> Receipt:
        raise NotImplementedError


class MockX402Rail(PaymentRail):
    """Faithful mock of the x402 flow (Coinbase, HTTP 402):
      1. agent requests the resource -> merchant returns 402 Payment Required
         with payment requirements (amount, asset, pay-to address, network),
      2. agent returns a signed payment payload,
      3. a facilitator verifies + settles on-chain and returns a settlement ref.
    Here we simulate the handshake and mint a deterministic fake tx hash — no
    chain, no money. The real rail (Base Sepolia + a facilitator) returns a real
    tx hash through this same interface, so nothing downstream changes.
    """
    name = "x402-mock"

    def pay(self, proposal):
        # simulate the 402 -> signed-payload -> facilitator-settle handshake
        seed = f"{proposal.id}:{proposal.total}:{proposal.merchant}".encode()
        tx = "0x" + hashlib.sha256(seed).hexdigest()[:40]
        return Receipt(id=f"rcpt_{uuid.uuid4().hex[:8]}", proposal_id=proposal.id,
                       merchant=proposal.merchant, total=proposal.total,
                       currency=proposal.currency, rail=self.name, settlement_ref=tx)
