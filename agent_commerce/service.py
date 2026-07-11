"""The service seam any assistant calls, plus the audit trail.

Method set == the mock APIs the brief asks for:
  create_proposal -> request_approval -> execute_payment -> get_receipt
  -> get_order_status -> cancel -> return_order

In-memory stores stand in for the mock merchant/orders/returns backend; the audit
log is the append-only 'what the user agreed to' record.
"""
import uuid

from .models import AuditEvent, Approval, LineItem, Order, Proposal, Receipt
from .policy import PolicyEngine
from .rails import ApprovalChannel, PaymentNeedsAuthentication, PaymentRail


def _nid(prefix):
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


class CommerceService:
    def __init__(self, policy: PolicyEngine, approval: ApprovalChannel, rail: PaymentRail):
        self.policy = policy
        self.approval = approval
        self.rail = rail
        self.audit: list[AuditEvent] = []
        self.proposals: dict[str, Proposal] = {}
        self.receipts: dict[str, Receipt] = {}
        self.orders: dict[str, Order] = {}
        self._status: dict[str, str] = {}   # proposal_id -> proposed|approved|denied

    def _log(self, kind, **detail):
        self.audit.append(AuditEvent(kind, detail))

    # ---- seam --------------------------------------------------------------
    def create_proposal(self, *, merchant, items: list[LineItem], delivery=None,
                        returns=None, offer_url=None, category=None) -> Proposal:
        total = round(sum(li.subtotal for li in items), 2)
        currency = items[0].currency if items else "PLN"
        p = Proposal(id=_nid("prop"), merchant=merchant, items=items, total=total,
                     currency=currency, delivery=delivery, returns=returns,
                     offer_url=offer_url, category=category)
        self.proposals[p.id] = p
        self._status[p.id] = "proposed"
        self._log("proposed", proposal_id=p.id, merchant=merchant, total=total, currency=currency)
        return p

    def request_approval(self, proposal: Proposal):
        """Auto-approve within policy limits, else ask the user out-of-tab.
        Returns (Decision, Approval|None)."""
        decision = self.policy.evaluate(proposal)
        if decision.outcome == "deny":
            self._status[proposal.id] = "denied"
            self._log("denied", proposal_id=proposal.id, reasons=decision.reasons)
            return decision, None
        if decision.outcome == "auto":
            self._status[proposal.id] = "approved"
            self._log("approved", proposal_id=proposal.id, mode="auto", reasons=decision.reasons)
            return decision, Approval(proposal.id, True, "policy-auto", note="within limits")
        # needs_approval -> out of tab
        self._log("approval_requested", proposal_id=proposal.id,
                  channel=self.approval.name, reasons=decision.reasons)
        approval = self.approval.request(proposal, decision.reasons)
        self._status[proposal.id] = "approved" if approval.approved else "denied"
        self._log("approved" if approval.approved else "denied",
                  proposal_id=proposal.id, mode=self.approval.name, note=approval.note)
        return decision, approval

    def execute_payment(self, proposal: Proposal) -> Receipt:
        if self._status.get(proposal.id) != "approved":
            raise RuntimeError(f"proposal {proposal.id} not approved (status={self._status.get(proposal.id)})")
        try:
            receipt = self.rail.pay(proposal)
        except PaymentNeedsAuthentication as e:
            # bank wants re-authentication (3-D Secure) — the agent cannot omit it
            self._log("payment_requires_action", proposal_id=proposal.id,
                      payment_intent=e.payment_intent_id)
            raise
        self.receipts[receipt.id] = receipt
        self.policy.record_spend(proposal)
        self._log("charged", proposal_id=proposal.id, receipt_id=receipt.id,
                  rail=receipt.rail, settlement_ref=receipt.settlement_ref, total=receipt.total)
        order = Order(id=_nid("ord"), proposal_id=proposal.id, receipt_id=receipt.id,
                      merchant=proposal.merchant, status="confirmed")
        self.orders[order.id] = order
        self._log("order_created", order_id=order.id, proposal_id=proposal.id, merchant=order.merchant)
        return receipt

    def get_receipt(self, receipt_id) -> Receipt | None:
        return self.receipts.get(receipt_id)

    def get_order_status(self, order_id) -> str | None:
        o = self.orders.get(order_id)
        return o.status if o else None

    def order_for_proposal(self, proposal_id) -> Order | None:
        return next((o for o in self.orders.values() if o.proposal_id == proposal_id), None)

    def cancel(self, order_id) -> Order | None:
        o = self.orders.get(order_id)
        if o and o.status in ("confirmed", "shipped"):
            o.status = "cancelled"
            self._log("cancelled", order_id=order_id)
        return o

    def return_order(self, order_id, reason=None) -> Order | None:
        o = self.orders.get(order_id)
        if o and o.status in ("confirmed", "shipped", "delivered"):
            o.status = "returned"
            self._log("returned", order_id=order_id, reason=reason)
        return o
