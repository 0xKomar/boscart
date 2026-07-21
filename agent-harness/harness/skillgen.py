"""Recon -> durable site playbook generator (Option A).

After a recon pass drives a store from product page to the final payment page,
distill the observed trace into a `skills/<host>.md` playbook the planner reuses
on later buys, so it skips blind exploration. Durable facts only (button/label
text, step order) — never pixel coords, #ref numbers, or task narration.
"""
import json
import os

from openai import OpenAI

from harness.skills import _DIR, _host

SYSTEM = """You write a durable, reusable playbook for an autonomous shopping agent that buys ONE product on a specific e-commerce site.
You are given the trace of a RECON run (actions taken + page structure at each step) that navigated from a product page toward the final payment page.
Distill the STABLE shape of this site's buy flow into a concise Markdown playbook with imperative bullets. Cover:
- Consent/cookie: exact button TEXT to accept or dismiss.
- Add to cart: the control text; any required variant/option to pick first.
- Reach cart / checkout: button or link text, or the URL pattern.
- Guest checkout vs login: which path to take.
- Checkout steps, in order (their visible labels).
- Form fields: map each field label to the vault key to fill it (first_name, last_name, email, phone, street, house_number, zip, city, country). Note single vs split name/address fields.
- Delivery: which option to pick. Prefer courier/home delivery; avoid map/pickup-point pickers when a simpler option exists.
- Payment: list the available methods. Prefer an online method (BLIK / card / fast bank transfer). Do NOT default to cash on delivery ("za pobraniem" / "płatność przy odbiorze") — only pick it if the buyer's preference explicitly asks for it.
- STOP: the EXACT text of the final place-order/pay button to stop before.
- Gotchas: blocking overlays, chat widgets, re-selecting shipping after a payment change, etc.
Rules: use TEXT and LABELS, never pixel coordinates or #ref numbers (they change between runs). Capture the durable map, not a play-by-play of the recon. Keep under ~1500 characters. Output raw Markdown, no code fences."""


def _transcript(trace, max_steps=45, render_chars=600):
    lines = []
    for t in trace[:max_steps]:
        lines.append(f"STEP {t['step']} url={t['url']}")
        lines.append(f"  action={json.dumps(t['action'])}")
        render = (t.get("render") or "")[:render_chars]
        if render:
            lines.append(f"  page:\n{render}")
    return "\n".join(lines)


def _strip_fences(md):
    md = md.strip()
    if md.startswith("```"):
        md = md.strip("`")
        first, _, rest = md.partition("\n")
        if first.strip().lower() in ("markdown", "md"):
            md = rest
    return md.strip()


SYSTEM_PATCH = """You improve a reusable playbook (skill) for an autonomous shopping agent, given a run that FAILED to reach the order-review page.
You get: the current skill, the run outcome/reason, and the agent's action trace (with page structure per step). The agent likely looped, clicked the wrong thing, got distracted, or missed a required step.
Diagnose the stall from the trace, then output an IMPROVED full skill that fixes it — add the missing/exact step, name the precise button/field/label to use, and the trap to avoid (distracting widgets, wrong delivery/payment option, pickers, modals). Prefer deterministic shortcuts (e.g. a `goto` to a known checkout URL) where a page is distraction-prone.
Rules: keep everything that already works; only fix the failure. Use TEXT and LABELS, never pixel coordinates or #ref numbers. Output the COMPLETE updated skill as raw Markdown, no code fences, under ~3500 characters."""


def patch_skill(host, url, trace, current_skill, outcome, reason, model=None):
    """Rewrite skills/<host>.md to fix whatever made a run stall. Returns path or None."""
    if not host or not trace:
        return None
    model = model or os.getenv("SKILLGEN_MODEL", os.getenv("PLANNER_MODEL", "gpt-5.5"))
    client = OpenAI()
    user = (
        f"SITE: {host}\nPRODUCT URL: {url}\n"
        f"RUN OUTCOME: {outcome} — {reason}\n\n"
        f"CURRENT SKILL:\n{current_skill or '(none yet)'}\n\n"
        f"FAILED RUN TRACE (product page -> where it stalled):\n{_transcript(trace)}\n\n"
        f"Output the improved skills/{host}.md now."
    )
    kwargs = dict(
        model=model,
        messages=[{"role": "system", "content": SYSTEM_PATCH}, {"role": "user", "content": user}],
        max_completion_tokens=int(os.getenv("SKILLGEN_MAX_TOKENS", "6000")),
    )
    effort = os.getenv("SKILLGEN_EFFORT", "low")
    if effort:
        kwargs["reasoning_effort"] = effort

    def _run(kw):
        try:
            return client.chat.completions.create(**kw)
        except Exception:
            kw = {k: v for k, v in kw.items() if k != "reasoning_effort"}
            return client.chat.completions.create(**kw)

    md = _strip_fences(_run(kwargs).choices[0].message.content or "")
    if not md:
        kwargs["max_completion_tokens"] = 9000
        kwargs.pop("reasoning_effort", None)
        md = _strip_fences(_run(kwargs).choices[0].message.content or "")
    if not md:
        return None
    os.makedirs(_DIR, exist_ok=True)
    path = os.path.join(_DIR, f"{host}.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write(md + "\n")
    return path


def generate_skill(host, url, trace, model=None):
    """Write skills/<host>.md from a recon trace. Returns the path, or None."""
    if not host or not trace:
        return None
    model = model or os.getenv("SKILLGEN_MODEL", os.getenv("PLANNER_MODEL", "gpt-5.5"))
    client = OpenAI()
    user = (
        f"SITE: {host}\nPRODUCT URL: {url}\n\n"
        f"RECON TRACE (product page -> checkout):\n{_transcript(trace)}\n\n"
        f"Write skills/{host}.md now."
    )
    kwargs = dict(
        model=model,
        messages=[{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}],
        max_completion_tokens=int(os.getenv("SKILLGEN_MAX_TOKENS", "6000")),
    )
    effort = os.getenv("SKILLGEN_EFFORT", "low")
    if effort:
        kwargs["reasoning_effort"] = effort

    def _run(kw):
        try:
            return client.chat.completions.create(**kw)
        except Exception:
            kw = {k: v for k, v in kw.items() if k != "reasoning_effort"}
            return client.chat.completions.create(**kw)

    resp = _run(kwargs)
    md = _strip_fences(resp.choices[0].message.content or "")
    if not md:
        # reasoning likely consumed the budget — retry bigger, no effort cap
        kwargs["max_completion_tokens"] = 9000
        kwargs.pop("reasoning_effort", None)
        md = _strip_fences(_run(kwargs).choices[0].message.content or "")
    if not md:
        return None
    os.makedirs(_DIR, exist_ok=True)
    path = os.path.join(_DIR, f"{host}.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write(md + "\n")
    return path
