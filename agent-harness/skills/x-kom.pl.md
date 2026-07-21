# x-kom.pl buy flow (authored from a live walk-through)

Steps bar: Koszyk → Logowanie lub rejestracja → Dostawa i płatność → Podsumowanie.
URLs: cart `/koszyk`, login `/zamowienie/logowanie-lub-rejestracja`, order `/zamowienie`.

- **Consent:** if a cookie modal ("Dostosowujemy się do Ciebie") shows, click **"W porządku"**.
- **Add to cart:** click **"Dodaj do koszyka"** ONCE. An accessories drawer ("Produkt dodany do koszyka") opens. Do NOT add again, do NOT click accessories, do NOT type in the search box. Then go STRAIGHT to the cart: emit a `goto` action to `https://www.x-kom.pl/koszyk` (most reliable), or click **"Przejdź do koszyka"** in the drawer.
- **Cart** (`/koszyk`): the ONLY goal is to proceed. If quantity > 1, set it to 1. Then emit a `goto` action to `https://www.x-kom.pl/zamowienie/logowanie-lub-rejestracja` (most reliable), or click the green **"Przejdź do dostawy"** in the right-hand summary. IGNORE everything else on this page — recommended products ("Może jeszcze to Ci się przyda"), "Zapisz jako listę", promo code, the payment-logo strip. Do NOT click any product image or link (that bounces you back to a product page).
- **Login:** click **"Kontynuuj bez logowania"** (guest). Do NOT log in.

## Dostawa i płatność (`/zamowienie`)
- **Sposób dostawy** — CLICK the radio button on the **Kurier** row (first option, delivery to address) unless the user's preference is explicitly a pickup point. NEVER select **Salon x-kom** or **InPost Paczkomat 24/7** — selecting them shows a **"Wybierz punkt"** store/locker picker (map) that stalls the flow. Confirm Kurier's radio is filled before continuing.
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
- Tick **"Akceptuję regulamin sklepu"** if required to proceed (do not tick optional marketing/opinion consents).
- Click **"Przejdź do podsumowania"** → Podsumowanie (step 4).

## STOP
- On **Podsumowanie** (step 4), STOP before the final order button (**"Kupuję i płacę"** / **"Zamawiam z obowiązkiem zapłaty"**) — do not place the order.

## Gotchas
- Fields are plain inputs (no address autocomplete) — fill them directly; do not expect suggestions.
- NEVER click the chat widget or its bottom-right bubble ("Cześć! Jak możemy Ci pomóc?" / "Czat" / "Przejdź do czatu" / "Wybierz kategorię"). If it opens, it covers the "Przejdź do podsumowania" button — close it with the ▾ / collapse control at its top-right before proceeding.
- On "Dostawa i płatność" everything (delivery, address, payment) is ONE page. Finalize: Kurier radio → address saved → select payment method ONCE → tick "Akceptuję regulamin" if shown → click **"Przejdź do podsumowania"**. That proceed button is the GREEN button in the RIGHT-HAND order summary (next to the "Do zapłaty" total) — NOT at the bottom of the payment list. After selecting payment, scroll UP to the summary and click it. Do not re-click already-selected options or keep clicking payment tiles.
- The address form opens from **"Dodaj adres"**; delivery term ("wybór terminu") only appears after the address is entered.
