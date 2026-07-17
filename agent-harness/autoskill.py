"""Auto-skill-patch loop.

Run the agent; if it stalls (doesn't reach order-review), patch the site skill
from the failed action trace and retry — converge to a working checkout hands-free.
Automates the manual "run -> diagnose -> edit skill -> rerun" grind (the x-kom loop).

Usage:
  python autoskill.py --url <product-url> --goal "..." --attempts 4
"""
import argparse
import json
import os

from dotenv import load_dotenv

from runner import run
from harness.skills import _host, _DIR
from harness.skillgen import patch_skill

load_dotenv()

# handoff = a genuine human gate (captcha/OTP/3DS), not a skill failure — stop, don't patch.
SUCCESS = ("done", "handoff")


def _skill_text(host):
    p = os.path.join(_DIR, f"{host}.md")
    return open(p, encoding="utf-8").read() if os.path.isfile(p) else ""


def improve(url, goal, attempts=4, engine="chromium", max_steps=40, stop_before_pay=True):
    host = _host(url)
    result = None
    for a in range(1, attempts + 1):
        run_id = f"auto{a}"
        target = {"name": "adhoc", "url": url, "goal": goal,
                  "stop_before_pay": stop_before_pay, "max_steps": max_steps,
                  "login_domain": None, "run_id": run_id, "recon": False}
        print(f"\n===== attempt {a}/{attempts} =====")
        result = run(target, engine=engine) or {}
        outcome = result.get("outcome")
        print(f"[auto] attempt {a}: outcome={outcome} — {str(result.get('reason',''))[:90]}")
        if outcome in SUCCESS:
            print(f"[auto] SUCCESS on attempt {a} (milestones: {result.get('milestones')})")
            return result
        # stalled -> learn from the trace and patch the skill
        try:
            trace = json.load(open(os.path.join("runs", run_id, "trace.json"), encoding="utf-8"))
        except (OSError, ValueError):
            trace = []
        if not trace:
            print("[auto] no trace to learn from; stopping")
            break
        p = patch_skill(host, url, trace, _skill_text(host), outcome, result.get("reason", ""))
        if not p:
            print("[auto] skill patch failed; stopping")
            break
        print(f"[auto] patched skill -> {p}; retrying")
    print(f"[auto] did not converge in {attempts} attempts")
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--goal", default="Add this product to the cart and reach the order-review / payment page.")
    ap.add_argument("--attempts", type=int, default=4)
    ap.add_argument("--engine", default="chromium")
    ap.add_argument("--max-steps", type=int, default=40)
    args = ap.parse_args()
    res = improve(args.url, args.goal, attempts=args.attempts, engine=args.engine, max_steps=args.max_steps)
    print("\n__AUTOSKILL_RESULT__ " + json.dumps(res or {}))


if __name__ == "__main__":
    main()
