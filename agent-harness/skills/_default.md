# Default checkout playbook (any store)

- Cookie/consent: a best-effort auto-dismiss runs each step. If a banner still
  blocks the page, click the accept control yourself ("Accept all" / "Akceptuję" /
  "Zaakceptuj wszystkie") — in any language.
- Prefer guest / no-account checkout ("Kup bez konta", "Zamawiam bez rejestracji",
  "Kup jako gość", "Continue as guest").
- Fill the address from the profile. If street and house number are SEPARATE
  fields, put the street name in the street field and {{vault.house_number}} in the
  house-number field (a number only) — never the whole address in one field.
- Card expiry: use {{vault.card_expiry_mm_yy}} for one combined MM/YY field. For
  separate fields use {{vault.exp_month}} and {{vault.exp_year_short}} for YY, or
  {{vault.exp_year}} only when the field explicitly asks for YYYY.
- One size/variant per product: if a size selector exists, pick an available size
  before adding to the cart. Verify the cart is NOT empty before going to checkout.
- STOP before the final pay/submit button (this is stop_before_pay). A fully
  populated, ready-to-submit checkout is the goal.
- HANDOFF (do not fight) when: a CAPTCHA/bot-check appears; an account/login is
  REQUIRED to continue; or the card fields sit inside a secure payment iframe
  (Adyen / Stripe / Przelewy24 / PayU) you cannot fill.
