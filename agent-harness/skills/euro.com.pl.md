# euro.com.pl (RTV Euro AGD)

- Loads fine in a real browser (plain HTTP is 403 at the WAF — ignore, you are a browser).
- Cookie/RODO banner ("Witamy! Stosujemy pliki cookie…") is auto-dismissed; if it
  lingers, accept it.
- Add to basket ("Dodaj do koszyka"), then go to the cart. At the login step choose
  "Kup bez konta" (guest) — do NOT log in. Then pick "Osoba fizyczna".
- Address fields are SEPARATE — map them precisely:
  - "Ulica" = {{vault.street}} (street name only, no number)
  - "Numer domu" = {{vault.house_number}} (a number only)
  - "Numer mieszkania" = {{vault.apartment}}
  - "Kod pocztowy" = {{vault.zip}} · "Miejscowość" = {{vault.city}}
- Payment offers "Przelew tradycyjny" (bank transfer) — no card iframe, so you CAN
  reach the final step. The final button is "Zamawiam z obowiązkiem zapłaty" —
  do NOT click it. Stop there (ready-to-order = success).
