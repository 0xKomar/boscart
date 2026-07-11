"""Entrypoint: run the observe -> decide -> act -> recover loop until the agent
reports done / handoff, or the step cap is hit.

Usage:
  python runner.py --target saucedemo
  python runner.py --url https://shop.example/product/123 --goal "buy this" --stop-before-pay
  python runner.py --target saucedemo --engine chromium   # fallback engine on locked-down boxes
"""
import argparse
import json
import os
import time

import yaml
from dotenv import load_dotenv

from harness.browser import Browser
from harness.observe import observe, render_for_planner
from harness.act import act
from harness.recover import auto_dismiss, detect_block
from harness.skills import notes_for
from planner import Planner
from vault import Vault
from router import choose_track

load_dotenv()


def load_target(args):
    if args.url:
        return {
            "name": "adhoc",
            "url": args.url,
            "goal": args.goal or "Add this product to the cart and reach the order-review page.",
            "stop_before_pay": args.stop_before_pay,
            "max_steps": args.max_steps,
            "login_domain": None,
        }
    with open("targets.yaml") as f:
        targets = yaml.safe_load(f)["targets"]
    for t in targets:
        if t["name"] == args.target:
            t.setdefault("max_steps", 30)
            t.setdefault("stop_before_pay", False)
            t.setdefault("login_domain", None)
            return t
    raise SystemExit(f"target '{args.target}' not found in targets.yaml")


def run(target, engine=None):
    if engine:
        os.environ["ENGINE"] = engine

    track = choose_track(target["url"])
    print(f"[router] {target['name']} -> Track {track}")
    if track == "A":
        print("[router] protocol path is owned by the payments teammate; not handled here.")
        return

    runs_dir = os.path.join("runs", f"{target['name']}-{int(time.time())}")
    os.makedirs(runs_dir, exist_ok=True)

    vault = Vault()
    if target.get("login_domain"):
        vault.for_login(target["login_domain"])

    planner = Planner()
    browser = Browser()
    history = []
    prev_sig, repeats = None, 0
    last_notes = ""

    try:
        browser.start()
        browser.goto(target["url"])

        for step in range(1, target["max_steps"] + 1):
            # RECOVER (pre): clear overlays, then check for human-only gates.
            auto_dismiss(browser.page)
            blocked, reason = detect_block(browser.page)
            if blocked:
                path = os.path.join(runs_dir, f"{step:02d}-handoff.png")
                browser.screenshot(path)
                print(f"[step {step}] HANDOFF -> {reason}  ({path})")
                print("  A human must complete this gate. Pausing.")
                break

            # OBSERVE  (screenshot goes to the planner too — vision, like a browser harness)
            state = observe(browser.page)
            shot = os.path.join(runs_dir, f"{step:02d}.png")
            browser.screenshot(shot)
            png = None
            try:
                with open(shot, "rb") as fh:
                    png = fh.read()
            except Exception:
                pass

            # DECIDE (with the host-specific skill / playbook, if one matches)
            notes = notes_for(state.get("url", ""))
            if notes and notes != last_notes:
                print(f"[skill] loaded site playbook for {state.get('url', '')[:60]}")
                last_notes = notes
            action = planner.next_action(
                target["goal"], target["stop_before_pay"],
                render_for_planner(state), vault.planner_keys(), history,
                screenshot_png=png, site_notes=notes,
            )
            safe = {k: v for k, v in action.items() if k != "text" or "{{" in str(v)}
            print(f"[step {step}] {json.dumps(safe)}")
            history.append(safe)

            # loop guard: nudge on 3x identical, hard-stop on 5x (kills scroll/click loops)
            sig = (action.get("action"), action.get("ref"), str(action.get("text"))[:40],
                   action.get("x"), action.get("y"), action.get("direction"))
            repeats = repeats + 1 if sig == prev_sig else 0
            prev_sig = sig
            if repeats == 2:
                history.append({"note": "You repeated the same action 3x with no visible progress — "
                                        "a cookie/consent banner may be blocking the page; dismiss it "
                                        "or pick a different visible control."})
            if repeats >= 4:
                browser.screenshot(os.path.join(runs_dir, f"{step:02d}-stuck.png"))
                print(f"[stuck] same action x5 ({sig}); aborting to avoid a loop.")
                break

            if action.get("action") == "done":
                browser.screenshot(os.path.join(runs_dir, f"{step:02d}-done.png"))
                print(f"[done] {action.get('reason','')}")
                break
            if action.get("action") == "handoff":
                browser.screenshot(os.path.join(runs_dir, f"{step:02d}-handoff.png"))
                print(f"[handoff] {action.get('reason','')}")
                break

            # ACT
            try:
                act(browser, action, vault)
            except Exception as e:
                print(f"  [act error] {repr(e)[:160]} — re-observing")
        else:
            print("[stop] hit max_steps without a terminal state.")

        print(f"[artifacts] screenshots in {runs_dir}/")
    finally:
        browser.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", help="name from targets.yaml")
    ap.add_argument("--url", help="ad-hoc product URL")
    ap.add_argument("--goal", help="ad-hoc goal text")
    ap.add_argument("--stop-before-pay", action="store_true")
    ap.add_argument("--max-steps", type=int, default=40)
    ap.add_argument("--engine", choices=["camoufox", "chromium", "firefox"])
    args = ap.parse_args()
    if not args.target and not args.url:
        ap.error("pass --target NAME or --url URL")
    run(load_target(args), engine=args.engine)


if __name__ == "__main__":
    main()
