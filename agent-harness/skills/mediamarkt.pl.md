# mediamarkt.pl buy flow (authored from a live walk-through)

Checkout URLs: cart `/pl/checkout`, login `/pl/checkout/login`, address `/pl/checkout/address`, then delivery, payment, `Zamów`.

- **Consent:** if a cookie banner shows, click **"Akceptuję wszystkie"**.
- **Add to cart:** click **"Dodaj do koszyka"** (a normal click, not JS).
- **Upsell drawer:** adding opens a **"Dokończ zakup"** drawer offering services/accessories. Do NOT tick add-ons. Click **"Dalej"** to skip each upsell page (usually 2), then click **"Przejdź do koszyka"**.
- **Cart** (`/pl/checkout`): click **"Przejdź dalej"** (red, right summary).
- **Login** (`/pl/checkout/login`): click **"Kupuj jako gość"**. Do NOT enter email/password or use Google/Apple login.

## Address (`/pl/checkout/address`)
- Select **"Klient prywatny"**. Salutation: pick **"Nie chcę podawać"** if present.
- Fill: **Imię** → first_name, **Nazwisko** → last_name, **Telefon** → phone, **E-mail** → email.
- **"Czy potrzebujesz faktury?"** → choose **"Nie potrzebuję faktury"**.
- **ADDRESS — use manual entry (more control):** click **"Wpisz adres ręcznie"**. Do NOT use the **"Adres wyszukiwania..."** autocomplete — its suggestions are grouped and multi-level (street → city → building) and unreliable. In the revealed plain fields fill: **Ulica** → street, **Nr domu** → house_number, **Kod pocztowy** → zip, **Miejscowość** → city. NEVER type the address into Imię or Nazwisko.
- Continue with **"Przejdź dalej"**.

## Delivery ("Wybór dostawy")
- Tiles: **"Do sklepu"**, **"Punkt odbioru"** (pickup point / paczkomat), **"Kurier"** (courier to address). Pick the tile matching the user's delivery preference; if none set, choose **"Kurier"**. Then pick the shipping option (default **"Wysyłka standardowa"**, 0 zł). Use the map / pickup-point picker only if the preference is a pickup point.

## Payment ("Sposób płatności")
- Methods: **BLIK**, **BLIK Płacę Później**, **Przelewy24**, **Karta płatnicza**, **Raty**, **PayPo**, **"Płatność przy odbiorze"**. Pick the method matching the user's payment preference; if none set, choose an online method — **BLIK** (or **Karta płatnicza**). Do NOT default to **"Płatność przy odbiorze"** (cash on delivery); only pick it if the buyer's preference explicitly asks for pay-on-delivery. Do NOT enter card numbers under stop_before_pay.

## STOP
- Final step is **"Zamów"** / "Podsumowanie zamówienia". STOP before clicking **"Zamawiam i płacę"** — do not place the order.

## Gotchas
- Ignore the bottom-right chat widget ("Zapytaj konsultanta online").
- If changing payment resets delivery, go back to "Wybór dostawy" and reselect.
