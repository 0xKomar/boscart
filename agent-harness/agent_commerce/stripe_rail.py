"""Real Stripe test-mode payment rail — autonomous off_session charges.

Consent-once, then charge-within-scope:
  * _ensure_mandate(): one-time, we save a payment method to a Customer with
    off_session usage — the 'user authorized this once' step (in production, this
    is where the single 3-D Secure / app tap happens).
  * pay(): the agent creates an off_session, auto-confirmed PaymentIntent with NO
    user present. Test mode => a real `payment_intent` object (visible in the
    Stripe dashboard), test card, zero real money.
  * If the bank wants re-authentication, Stripe raises authentication_required and
    we surface PaymentNeedsAuthentication — the agent pauses (the 3-D Secure that
    cannot be omitted).

Refuses anything but a test key (sk_test_...). Enabled when STRIPE_API_KEY is set;
otherwise the demo falls back to MockX402Rail.
"""
import os
import uuid

import stripe

from .models import Proposal, Receipt
from .rails import PaymentNeedsAuthentication, PaymentRail

# error classes moved around across stripe-python versions — resolve both ways
_CardError = getattr(stripe, "CardError", None) or stripe.error.CardError
_StripeError = getattr(stripe, "StripeError", None) or stripe.error.StripeError


class StripeTestRail(PaymentRail):
    name = "stripe-test"

    def __init__(self, api_key=None, test_pm=None):
        key = api_key or os.environ.get("STRIPE_API_KEY", "")
        if not key.startswith("sk_test"):
            raise ValueError("STRIPE_API_KEY must be a TEST key (sk_test_...) — refusing to run")
        stripe.api_key = key
        # optional override, e.g. STRIPE_TEST_PM=pm_card_authenticationRequired to
        # demo the 3-D Secure pause path
        self._test_pm = test_pm or os.getenv("STRIPE_TEST_PM")
        self._customer_id = None
        self._pm_id = None

    def _ensure_mandate(self):
        """One-time 'the user consented': attach a payment method to a Customer,
        authorized for off_session use. Real app: once, with the user + SCA."""
        if self._customer_id:
            return
        cust = stripe.Customer.create(description="Boski agent — test buyer")
        if self._test_pm:
            pm = stripe.PaymentMethod.attach(self._test_pm, customer=cust.id)
        else:
            pm = stripe.PaymentMethod.create(type="card", card={"token": "tok_visa"})
            stripe.PaymentMethod.attach(pm.id, customer=cust.id)
        self._customer_id, self._pm_id = cust.id, pm.id

    def pay(self, proposal: Proposal) -> Receipt:
        self._ensure_mandate()
        currency = os.getenv("STRIPE_CURRENCY", proposal.currency).lower()
        amount_minor = int(round(proposal.total * 100))
        try:
            pi = stripe.PaymentIntent.create(
                amount=amount_minor,
                currency=currency,
                customer=self._customer_id,
                payment_method=self._pm_id,
                off_session=True,   # agent-initiated, user not present
                confirm=True,       # create + confirm in one call
                description=f"Boski agent purchase — {proposal.merchant}",
                metadata={"proposal_id": proposal.id, "merchant": proposal.merchant},
            )
        except _CardError as e:
            pi = getattr(getattr(e, "error", None), "payment_intent", None)
            raise PaymentNeedsAuthentication(getattr(pi, "id", "unknown"))
        except _StripeError as e:
            raise RuntimeError(f"stripe error: {getattr(e, 'user_message', None) or str(e)}")
        if pi.status == "succeeded":
            return Receipt(
                id=f"rcpt_{uuid.uuid4().hex[:8]}", proposal_id=proposal.id,
                merchant=proposal.merchant, total=proposal.total,
                currency=proposal.currency, rail=self.name, settlement_ref=pi.id)
        raise PaymentNeedsAuthentication(pi.id)
