Agentic Purchase Agent
Architecture & 7-Hour Hackathon Build Plan
Goal: Given a product as input, an agent autonomously navigates any merchant page and drives the purchase endto-end — handling logins, paywalls, and checkout — using the user's data and sandbox test-card credentials.
Prepared for a hackathon build sprint · July 2026
1. Executive summary & feasibility verdict
The realistic, demoable claim is: “For any product page, the agent autonomously reaches a fully-populated,
ready-to-submit checkout — and completes the purchase end-to-end on sites that support agent protocols or
run in sandbox mode.”
Two things make this achievable in a hackathon window:
• A browser harness driving a stealth browser (Camoufox) generalizes across unknown checkout layouts,
because the agent reasons over the live page each step instead of running hardcoded selectors.
• Sandbox test cards let us prove the full flow without spending real money or tripping live fraud controls.
What we will NOT try to defeat (by design, not by limitation): bank 3-D Secure / OTP codes sent to the real user,
hard CAPTCHA walls, and live card authorization on arbitrary merchants. These are handled by pausing and
handing back to the human, which is the correct and honest behavior for a purchasing agent.
2. Architecture: two tracks + a router
A single path cannot cover every site. We route each target to one of two execution tracks.
Track A — Protocol path (fast, when available)
A growing set of merchants expose structured agent-checkout APIs — the Agentic Commerce Protocol (OpenAI +
Stripe; Etsy and ~1M Shopify sellers), Google's AP2, and Coinbase's x402. When the target supports one, we skip
the browser: call the checkout API, build a cart, and pay with a delegated payment token — e.g. a Stripe Shared
Payment Token scoped to that one merchant and cart total. Clean and reliable, but only covers a minority of sites
today.
For a 7-hour build this is a STRETCH goal — wire one protocol demo only if time remains.
Track B — Browser-harness path (the “any site” MVP)
For everything else — most of the long tail — we drive a real browser. Camoufox (a hardened stealth Firefox,
Playwright-compatible) survives the bot detection that instantly kills vanilla automation on checkout pages. A
browser harness wraps it and exposes a clean observe/act interface to the LLM planner. This is where the
hackathon effort goes.
The router
A thin capability probe in front: does the site advertise ACP / AP2 / x402 support? If yes → Track A. If no (the
default) → Track B via Camoufox.
3. The agent loop (Track B)
The harness runs a loop until it hits a terminal state (order confirmation, or the ready-to-submit checkout we stop
at):
1. Observe — capture the accessibility tree + visible interactive elements (buttons, inputs, links) with stable
references, plus a screenshot. Normalize into a compact payload; the model never touches raw HTML.
2. Decide — the LLM planner reads the payload + the goal and returns one action (click element #N, type into
field, scroll, wait). Reasoning over the live page each step is what gives us “regardless of page.”
3. Act — Camoufox executes with human-like timing and mouse paths, then waits for the page to settle (network
idle, navigation complete, modals rendered).
4. Recover — catch cookie banners, upsell modals, interstitials, timeouts, redirects. Handle as normal steps, or
for OTP / hard CAPTCHA, pause and hand back to the human.
observe → decide → act → recover → repeat
4. Gate-handling matrix
Every real checkout throws these obstacles. How the agent treats each:
Obstacle Strategy PoC handling
Cookie / consent banner Detect & dismiss as a normal step Automatic
Login / account wall Fetch stored credentials from vault, fill Automatic
“Create account to buy”
paywall
Vault credentials, or guest-checkout branch Automatic
Upsell / newsletter modal Dismiss & continue Automatic
Address / autocomplete fields Fill from user profile Automatic
Payment form Fill with sandbox test card Automatic (test mode) / stop-beforesubmit (live)
CAPTCHA Detect → solver service or human pause Pause for human
3-D Secure / OTP Hand back to real user for the code Pause for human
5. Success criteria & test plan
Demo success = the pre-submit proof
For an arbitrary live site, the win is a screenshot of the fully-populated order-review page with a valid cart,
shipping, and card entered — one click before “Place order.” For sandbox/test-mode merchants, the win is a real
order confirmation number captured end-to-end.
Test targets (pick 3–4, easy → hard)
Target Why Expected outcome
Stripe-hosted test checkout / demo
store
Full e2e with test card 4242… Order confirmation captured
A Shopify dev store (test mode) Common real-world stack, test payments Order confirmation captured
A mainstream retailer product page Proves generalization + gate handling Ready-to-submit checkout (stop
before pay)
A site behind a login wall Proves credential-vault flow Logged in + cart reached
Sandbox cards: 4242 4242 4242 4242 (Visa, any future expiry, any CVC). Use 4000 0000 0000 3220 to
exercise a 3-D Secure pause.
6. Tech stack & repo skeleton
• Browser: Camoufox (stealth Firefox), driven via Playwright API.
• Harness: Browser Use or Stagehand pointed at Camoufox instead of stock Chromium — gives the observe/act
loop for free. (Or a thin custom harness if you want full control.)
• Planner: an LLM with vision + DOM reasoning; one action per step, structured output.
• Vault: a local encrypted JSON (user profile, shipping, login creds, sandbox card). Do not commit it.
• Language: Python (best Camoufox + Browser Use support).
Suggested layout:
agentic-buyer/
 runner.py # entrypoint: takes a product URL/name, runs the loop
 router.py # Track A vs Track B decision (probe protocol support)
 harness/
 browser.py # Camoufox launch + settle/wait logic
 observe.py # a11y tree + screenshot -> compact page state
 act.py # click / type / scroll executors (human-like)
 recover.py # banners, modals, CAPTCHA/OTP detection -> pause
 planner.py # LLM: page state + goal -> next action
 vault.py # encrypted user profile + sandbox card
 protocols/acp.py # STRETCH: delegated-token checkout
 targets.yaml # test sites + expected outcomes
7. The 7-hour plan
Time-boxed and de-risked: a walking skeleton first, generalization second, protocol stretch last. If you fall behind,
cut the stretch, not the demo.
Time Milestone Definition of done
0:00–0:45 Setup Camoufox + harness running; loads a page and prints observed
elements.
0:45–2:00 Walking skeleton Loop drives ONE known test store: product → cart → checkout,
hardcode-assisted OK.
2:00–3:30 Planner generalizes LLM chooses actions from page state (no hardcoded selectors);
works on a 2nd site.
3:30–4:30 Gates + vault Login wall, cookie/upsell modals, address autofill from vault all
handled.
Time Milestone Definition of done
4:30–5:30 Payment + stop logic Fills sandbox card; completes on test-mode site; stops-beforesubmit on live site with screenshot.
5:30–6:15 Harden + record Retries/settle waits tuned; run the 3–4 targets; capture a
GIF/screens of each.
6:15–7:00 Demo polish (+ stretch) Clean run-through + slide of the claim. If ahead: wire one ACP
protocol call.
8. Risks & de-scope decisions
Risk Mitigation
Bot detection blocks the browser Camoufox stealth + human-like timing; pick test targets known to be
automation-tolerant for the core demo.
Agent loops or stalls on a page Hard step-cap + timeout per page; recover.py escalates to human pause.
OTP / CAPTCHA on the demo path Choose targets that avoid them for the e2e run; show the pause-and-handoff
on a separate clip.
Live card declines on arbitrary site That's expected — success criterion there is the ready-to-submit screenshot,
not a charge.
Time overrun Protocol track (A) is the only cuttable scope; the browser MVP is the demo.
Appendix — references
• Agentic Commerce Protocol (OpenAI/Stripe) — https://www.agenticcommerce.dev/
• Stripe: developing an open standard for agentic commerce — https://stripe.com/blog/developing-an-openstandard-for-agentic-commerce
• Google Agent Payments Protocol (AP2) — https://cloud.google.com/blog/products/ai-machine-learning/announcingagents-to-payments-ap2-protocol
• Coinbase x402 protocol — https://github.com/coinbase/x402
• Visa Intelligent Commerce — https://techinformed.com/visa-opens-one-integration-for-ai-agent-payments/
• Anthropic Claude in Chrome (browser agent) — https://aitoolanalysis.com/claude-in-chrome-review/