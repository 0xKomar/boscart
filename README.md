# Agentic Purchase Agent — Track B (browser-harness fallback)

Given a product page, an LLM-driven agent navigates **any** merchant site and drives
the purchase: login walls, cookie banners, cart, checkout form-fill, and payment with
**sandbox test cards** — stopping (or handing off) at deliberate human gates (OTP, CAPTCHA).

This repo is the **fallback path**. The protocol path (ACP / AP2 / x402 with delegated
payment tokens) is owned separately and plugs in at `router.py`.

## The loop

```
observe  ->  decide  ->  act  ->  recover  ->  repeat
(a11y +      (LLM picks   (Camoufox   (banners/modals dismissed;
 elements)   1 action)    executes)    OTP/CAPTCHA -> human handoff)
```

| File | Role |
|---|---|
| `runner.py` | entrypoint + the loop, step cap, screenshots |
| `router.py` | Track A (protocol) vs Track B (browser) — seam for the payments teammate |
| `harness/browser.py` | Camoufox launch + page-settle logic (swap engine via `ENGINE=`) |
| `harness/observe.py` | live page -> compact list of interactive elements (stable refs) |
| `harness/act.py` | executes one action by ref; substitutes `{{vault.*}}` secrets here |
| `harness/recover.py` | auto-dismiss overlays; detect OTP/CAPTCHA -> handoff |
| `planner.py` | the LLM: page state + goal -> one JSON action (Anthropic by default) |
| `vault.py` | user profile / logins / sandbox card; the LLM sees key *names*, never values |
| `targets.yaml` | test sites, easy -> hard |

## Setup

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python -m camoufox fetch          # downloads the stealth Firefox binary

cp .env.example .env              # add your ANTHROPIC_API_KEY
cp vault.example.json vault.json  # add your profile + sandbox card
```

> Needs a machine where you can install browser system deps (a normal laptop is fine).
> `camoufox fetch` pulls from GitHub, so run it somewhere with open network access.

## Run

```bash
# Full e2e on an automation-friendly demo store (login -> cart -> checkout -> finish):
python runner.py --target saucedemo

# Any product page, stop one click before paying (the safe "reachability" proof):
python runner.py --url "https://shop.example/p/123" --goal "buy this" --stop-before-pay

# Watch it work (non-headless) or fall back to a vanilla engine:
HEADLESS=0 python runner.py --target saucedemo
python runner.py --target saucedemo --engine chromium
```

Screenshots for every step land in `runs/<target>-<ts>/`, including the `*-done.png`
or `*-handoff.png` that is your demo evidence.

## Success criteria

- **Test-mode merchants** (Sauce Labs, a Stripe test checkout): full purchase, capture the confirmation.
- **Live/arbitrary sites**: reach the fully-populated order-review page and screenshot it — do **not** submit (use `--stop-before-pay`). A test card would decline on a live merchant anyway; reachability is the win.

## Security notes

- Secrets live only in `vault.json` (gitignored). The planner is given key **names**
  and emits `{{vault.card_number}}` placeholders; `act.py` substitutes real values at
  execution time, so cards/passwords never enter the LLM context.
- OTP / 3-D Secure / CAPTCHA are intentionally **not** bypassed — the agent hands back
  to a human. That is correct behavior for a purchasing agent, not a limitation.
```
