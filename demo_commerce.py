"""End-to-end demo: proactive prompt -> discover -> decide -> approve -> pay ->
track -> resolve, over REAL pepper.pl offers, a consent/policy engine, an
out-of-tab (console) approval channel, and a mock x402 payment rail.

This is the story an assistant like Boski drives by calling the service seam.
Run:  python3 demo_commerce.py
"""
import os
from urllib.parse import urlparse

from dotenv import load_dotenv

from agent_commerce.discover import search_offers, resolve_merchant_url
from agent_commerce.models import LineItem
from agent_commerce.policy import Policy, PolicyEngine
from agent_commerce.rails import ConsoleApproval, MockX402Rail, PaymentNeedsAuthentication
from agent_commerce.service import CommerceService


def make_rail():
    """Real Stripe test rail when STRIPE_API_KEY is set, else the x402 mock."""
    if os.getenv("STRIPE_API_KEY", "").startswith("sk_test"):
        from agent_commerce.stripe_rail import StripeTestRail
        print("[rail]     Stripe test-mode — real off_session PaymentIntent")
        return StripeTestRail()
    print("[rail]     x402-mock (set STRIPE_API_KEY=sk_test_... for real Stripe test)")
    return MockX402Rail()

BUDGET = 300.0


def main():
    load_dotenv()  # pick up OPENAI_API_KEY / STRIPE_API_KEY from .env
    # 1) proactive trigger — Boski works before you ask
    print("=" * 64)
    print("Boski: Your running shoes are ~9 months / ~750 km old — near")
    print("       end of life. Budget <= 300 PLN, size 44. Finding a pair…")
    print("=" * 64 + "\n")

    # 2) discover — REAL offers from pepper.pl
    offers = search_offers("buty do biegania", limit=12)
    priced = [o for o in offers if o.price]
    print(f"[discover] {len(offers)} real deals from pepper.pl, {len(priced)} priced")

    # 3) decide — best pick within budget, then verify it's live on the merchant
    in_budget = [o for o in priced if o.price <= BUDGET] or priced
    pick = max(in_budget, key=lambda o: o.price)   # realistic pick; also exercises approval
    pick.merchant_url = resolve_merchant_url(pick)
    if not pick.merchant and pick.merchant_url:
        host = urlparse(pick.merchant_url).netloc.replace("www.", "")
        pick.merchant = host.split(".")[0].title()
    print(f"[decide]   {pick.title[:58]}")
    print(f"           {pick.price} PLN @ {pick.merchant or 'merchant'}")
    print(f"           verified live -> {pick.merchant_url}\n")

    # 4) wire the service: policy + out-of-tab approval + agent payment rail
    #    auto-approve <= AC_TX_LIMIT PLN (default 150); bigger asks the user.
    tx_limit = float(os.getenv("AC_TX_LIMIT", "150"))
    print(f"[policy]   auto-approve <= {tx_limit} PLN/purchase; above that -> ask you\n")
    policy = PolicyEngine(Policy(per_tx_limit=tx_limit, per_merchant_limit=1000, daily_limit=1500))
    svc = CommerceService(policy, ConsoleApproval(decision=True), make_rail())

    # 5) propose
    proposal = svc.create_proposal(
        merchant=pick.merchant or "merchant",
        items=[LineItem(title=pick.title, qty=1, unit_price=pick.price)],
        delivery="arrives Wed · free", returns="30-day free returns",
        offer_url=pick.merchant_url or pick.url, category="footwear")
    print(f"[propose]  {proposal.id} · total {proposal.total} {proposal.currency}\n")

    # 6) approve — auto within limits, else out-of-tab (the consent money-shot)
    decision, approval = svc.request_approval(proposal)
    print(f"\n[policy]   {decision.outcome} — {'; '.join(decision.reasons)}")
    if not (approval and approval.approved):
        print("[stop]     not approved.")
        return

    # 7) pay — real Stripe test PaymentIntent (off_session) or the x402 mock
    try:
        receipt = svc.execute_payment(proposal)
    except PaymentNeedsAuthentication as e:
        print(f"[pay]      bank wants 3-D Secure → agent pauses, user must approve in-app")
        print(f"           (payment_intent {e.payment_intent_id})")
        return
    print(f"[pay]      charged {receipt.total} {receipt.currency} via {receipt.rail}")
    print(f"           settlement ref: {receipt.settlement_ref}")
    order = svc.order_for_proposal(proposal.id)
    print(f"[order]    {order.id} · status={svc.get_order_status(order.id)}\n")

    # 8) resolve — after-purchase: wrong size -> return
    print("User: 'too small, send them back'")
    svc.return_order(order.id, reason="size too small")
    print(f"[resolve]  {order.id} · status={svc.get_order_status(order.id)}\n")

    # audit trail — what the user agreed to
    print("[audit] proposed → approved → charged → order → returned")
    for ev in svc.audit:
        print(f"   · {ev.kind:18} {ev.detail}")


if __name__ == "__main__":
    main()
