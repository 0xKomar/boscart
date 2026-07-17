# mediaexpert.pl (Media Expert) — verified end-to-end on a real browser

Steps bar: Dostawa → Płatność → Dane Klienta → Podsumowanie.
Checkout URLs: cart `/koszyk/lista`, account `/koszyk/konto`, delivery `/koszyk/transport`, payment `/koszyk/platnosc`, customer data `/koszyk/adres`, review `/koszyk/podsumowanie`.

- **Engine:** this site is behind Cloudflare — run with the stealth engine (Camoufox). Plain Chromium gets a "Potwierdź, że jesteś człowiekiem" Turnstile challenge → handoff.
- **Consent:** if a cookie banner shows, click **"Zaakceptuj wszystkie"**.
- **Add to cart:** click the yellow **"DO KOSZYKA"** ONCE. The add is SILENT (no drawer, just the basket count updates). Do NOT re-click or use accessory/insurance upsells. Then go to the cart: emit a `goto` to `https://www.mediaexpert.pl/koszyk/lista`.
- **Cart** (`/koszyk/lista`): click **"PRZEJDŹ DO ZAMÓWIENIA"**.
- **Account** (`/koszyk/konto`): click **"Kontynuuj bez logowania"** (guest). Do NOT log in / use Google / Facebook.

## Delivery (`/koszyk/transport`)
- If a "Podaj swój kod pocztowy" postcode prompt shows, enter `{{vault.zip}}` and save; often a code is already remembered.
- Under **"Dostawa na adres"** select the **Kurier** row that shows **0,00 zł** with a **"Termin dostawy"** date (it carries a delivery term). Do NOT pick "Odbiór osobisty" (store pickup) unless the user prefers pickup.
- **CRITICAL — how to advance:** click **"PRZEJDŹ DO WYBORU PŁATNOŚCI"** by its **#ref** from the INTERACTIVE ELEMENTS list. That list contains only VISIBLE elements, so its #ref is already the correct (visible) button. Do NOT use `click_xy` / blind coordinates for it — that thrashes and misses. If clicking the #ref does not advance, the delivery term isn't set yet: first click (by #ref) the **Kurier** row that shows a **"Termin dostawy"** date, then click the proceed #ref once. Never repeat click_xy on this button.

## Payment (`/koszyk/platnosc`)
- Pick the method matching the user's payment preference (BLIK / Karta płatnicza przez Internet / tpay / Przy odbiorze). Default **BLIK**. Card & BLIK finish out-of-band (bank app / 3-D Secure) — that is a human step later, not now.
- The card blurb literally contains the words "3-D Secure" — that is descriptive text, NOT a challenge; do not treat it as a gate.

## Customer data (`/koszyk/adres`)
- Fill: **Imię**→first_name, **Nazwisko**→last_name, **E-mail**→email, **Ulica**→street, **Nr domu**→house_number, **Kod pocztowy**→zip, **Numer telefonu**→phone. **Miejscowość (city) auto-fills from the postcode** — leave it unless empty (then set city).
- **Trap:** leave the **"Hasło"** (password / "Załóż konto") field BLANK — typing there switches to account creation and blocks checkout. Ignore "Pokaż hasło" / "Inny adres dostawy".
- Tick the REQUIRED consent **"Oświadczam, że zapoznałem(-am) się i akceptuję…"** (regulamin) — click its label text (the checkbox hit-area is tiny). Do NOT tick the marketing "Chcę otrzymywać…" box.
- Click the VISIBLE **"PRZEJDŹ DO PODSUMOWANIA"** (right summary).

## STOP (`/koszyk/podsumowanie`)
- This is the review page (all steps ✓). STOP before the final **"ZAMAWIAM I PŁACĘ"** — do not click it. (BLIK also needs a bank-app code = human.)

## Gotchas
- Add-to-cart is silent — verify via the basket count, never re-add.
- Ignore the bottom-left chat bubble.
- Proceed buttons (PRZEJDŹ DO ...) and consent boxes: click them by their **#ref** from the element list (it lists only the visible instance). Avoid `click_xy` for anything that has a #ref — coordinates miss on this layout.
