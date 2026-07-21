# x-kom.pl buy flow (authored from a live walk-through)

## CRITICAL RULES (read first)
1. **On "Dostawa i płatność" (URL `/zamowienie`, heading "Sposób dostawy"), you have ALREADY passed the cart and login.** From here NEVER emit a `goto` to `/koszyk` or `/zamowienie/logowanie-lub-rejestracja`, and never re-click "Kontynuuj bez logowania". Re-navigating restarts an endless loop that never completes. Stay on this page and finish it.
2. **The "Przejdź do podsumowania" button does nothing until the required regulamin box is checked.** If you click it and the page does not change, the cause is the unchecked **"Akceptuję regulamin sklepu (wymagane)"** checkbox — check THAT box (the row whose label says "regulamin sklepu"), do NOT restart, then click proceed once. Never conclude the flow is broken; fix the checkbox.

Steps bar: Koszyk → Logowanie lub rejestracja → Dostawa i płatność → Podsumowanie.
URLs: cart `/koszyk`, login `/zamowienie/logowanie-lub-rejestracja`, order `/zamowienie`.

- **Start rule (critical):** you BEGIN on the exact product to buy. NEVER use the search box, never open categories/promo tiles, never click recommended / related / "Może Cię zainteresować" products, and never switch the product's colour/variant. Work only with the product you started on. Straying here adds the wrong item (e.g. a different-colour twin) to the cart.
- **Consent:** if a cookie modal ("Dostosowujemy się do Ciebie") shows, click **"W porządku"**.
- **Add to cart:** on the START product page click **"Dodaj do koszyka"** ONCE. A drawer ("Produkt dodany do koszyka") opens listing accessories AND other-colour variants of the same model (e.g. "Logitech M185 niebieska" next to the gray one you want). Do NOT click any product, accessory, or variant in that drawer, and do NOT type in the search box. Go straight to the cart: emit a `goto` to `https://www.x-kom.pl/koszyk` (most reliable), or click **"Przejdź do koszyka"** in the drawer.
- **Cart** (`/koszyk`): the cart MUST contain EXACTLY the one product you started on, quantity 1. Check the cart lines: if any EXTRA item is present — a different colour/variant of the same model, an accessory, a bundle — REMOVE it by clicking that line's remove control (trash icon / **"Usuń"**) until only the target product remains. If quantity > 1, set it to 1. Then proceed: emit a `goto` to `https://www.x-kom.pl/zamowienie/logowanie-lub-rejestracja` (most reliable), or click the green **"Przejdź do dostawy"** in the right-hand summary. IGNORE everything else — recommended products ("Może jeszcze to Ci się przyda"), "Zapisz jako listę", promo code, the payment-logo strip. Do NOT click any product image or link (that bounces you back to a product page).
- **Login:** click **"Kontynuuj bez logowania"** (guest). Do NOT log in.

## Dostawa i płatność (`/zamowienie`)
- **Sposób dostawy** — CLICK the radio on the **Kurier** row (first option, delivery to address) unless the user's preference is explicitly a pickup point. NEVER select **Salon x-kom**, **InPost Paczkomat 24/7**, or **Sklep Neonet** — selecting any of them shows a **"Wybierz punkt"** store/locker picker (map) that stalls the flow. If a **"Wybierz punkt"** button appears, you accidentally picked a pickup point — RE-CLICK the **Kurier** row to switch back (do NOT open the picker). Click Kurier's radio ONCE and confirm it is filled; do not keep clicking delivery rows (that cycles the selection onto a pickup point).
- **Kupujesz jako:** choose **"Osoba prywatna"**.
- **Adres dostawy:** click **"Dodaj adres"**, then fill (NOTE combined fields):
  - **"Imię i nazwisko lub nazwa"** (`recipientName`) → first_name + " " + last_name (ONE field).
  - **"Ulica i numer domu / mieszkania"** (`lines`) → street + house_number in ONE field (e.g. "Marszałkowska 12").
  - **"Kod pocztowy"** (`postCode`) → zip.
  - **"Miejscowość"** (`city`) → city.
  - **"Telefon"** (`phoneNumber`) → phone (9 digits).
  - **"E-mail"** (`email`) → email.
  - Save/confirm the address.
- **Sposób płatności** — options include **BLIK**, **Szybki przelew / tpay**, **Karta płatnicza**, **Google Pay**, **Apple Pay**, **BLIK Płacę Później**, **PayPo**, **Przelew tradycyjny**, **Płatność przy odbiorze**. Pick the method matching the user's payment preference; if none set, choose an online method — **BLIK** (or **Karta płatnicza**). Do NOT default to **"Płatność przy odbiorze"** (cash on delivery); only pick it if the buyer's preference explicitly asks for pay-on-delivery. Do NOT enter card numbers under stop_before_pay.
- **Regulamin (REQUIRED — most common stall):** under **"Zgody i oświadczenia"** there are three separate checkboxes: **"Zaznacz wszystkie"**, **"Akceptuję regulamin sklepu (wymagane)"**, and the optional **"Chcę podzielić się opinią o satysfakcji z zakupów"**. You MUST check the middle one — the checkbox on the row whose label contains **"regulamin sklepu"** and is marked red **"(wymagane)"**. Do NOT click "Zaznacz wszystkie" and do NOT click the opinion row (it is often pre-checked — leave it exactly as-is). These boxes sit close together; pick the correct one by its "regulamin sklepu" label, not by position.
- **Hard gate before proceeding:** the green **"Przejdź do podsumowania"** silently does nothing (stays on this page) while the required regulamin box is unchecked. Before clicking it, VERIFY the "Akceptuję regulamin sklepu" checkbox is actually CHECKED (filled). If it is not checked, click that checkbox first, confirm it is checked, THEN click the green proceed button ONCE.

## STOP
- On **Podsumowanie** (step 4), STOP before the final order button (**"Kupuję i płacę"** / **"Zamawiam z obowiązkiem zapłaty"**) — do not place the order.

## Gotchas
- Fields are plain inputs (no address autocomplete) — fill them directly; do not expect suggestions.
- NEVER click the chat widget or its bottom-right bubble ("Cześć! Jak możemy Ci pomóc?" / "Czat" / "Przejdź do czatu" / "Wybierz kategorię"). If it opens, it covers the "Przejdź do podsumowania" button — close it with the ▾ / collapse control at its top-right before proceeding.
- On "Dostawa i płatność" everything (delivery, address, payment) is ONE page. Finalize IN THIS ORDER: Kurier radio → address saved → (if a "Termin dostawy" date picker shows, pick the first available term) → select BLIK ONCE → **check "Akceptuję regulamin sklepu (wymagane)"** → click **"Przejdź do podsumowania"**. That proceed button is the GREEN button in the RIGHT-HAND order summary (next to the "Do zapłaty" total) — NOT at the bottom of the payment list. After selecting payment, scroll UP to the summary and click it. Do not re-click already-selected options or keep clicking payment tiles.
- **NEVER navigate backwards from "Dostawa i płatność" (step 3).** Do NOT `goto` the cart or the login page again, and do NOT re-do delivery/address once they are set. If clicking "Przejdź do podsumowania" leaves you on this same page, DO NOT restart the flow — the cause is almost always the unchecked required **"Akceptuję regulamin sklepu"** box (occasionally an unpicked delivery term). Fix that one field here, then click the green proceed once. Restarting from the cart/login is a loop trap that never completes.
- The address form opens from **"Dodaj adres"**; delivery term ("wybór terminu") only appears after the address is entered.
