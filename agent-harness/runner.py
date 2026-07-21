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
from harness.skills import notes_for, _host
from harness.skillgen import generate_skill
from harness import trajectory as traj_mod
from planner import Planner
from vault import Vault
from router import choose_track

load_dotenv()


def _cost_usd(tokens):
    """Rough USD estimate from token counts. Prices per 1M tokens, env-configurable."""
    pi = float(os.getenv("PRICE_IN_PER_M", "1.25"))
    po = float(os.getenv("PRICE_OUT_PER_M", "10"))
    return round(tokens.get("in", 0) / 1e6 * pi + tokens.get("out", 0) / 1e6 * po, 5)


def load_target(args):
    if args.url:
        return {
            "name": "adhoc",
            "url": args.url,
            "goal": args.goal or "Add this product to the cart and reach the order-review page.",
            "stop_before_pay": args.stop_before_pay,
            "max_steps": args.max_steps,
            "login_domain": None,
            "run_id": args.run_id,
            "recon": args.recon,
        }
    with open("targets.yaml") as f:
        targets = yaml.safe_load(f)["targets"]
    for t in targets:
        if t["name"] == args.target:
            t.setdefault("max_steps", 30)
            t.setdefault("stop_before_pay", False)
            t.setdefault("login_domain", None)
            t["recon"] = args.recon
            return t
    raise SystemExit(f"target '{args.target}' not found in targets.yaml")


def run(target, engine=None):
    if engine:
        os.environ["ENGINE"] = engine

    track = choose_track(target["url"])
    print(f"[router] {target['name']} -> Track {track}")
    result = {
        "url": target["url"], "goal": target["goal"], "track": track,
        "outcome": "unknown", "reason": "", "steps": 0, "artifacts_dir": None,
    }
    if track == "A":
        print("[router] protocol path is owned by the payments teammate; not handled here.")
        result.update(outcome="protocol_track_a",
                      reason="Merchant advertises an agent-commerce protocol; the payments rail handles this, not the browser.")
        return result

    runs_dir = os.path.join("runs", target.get("run_id") or f"{target['name']}-{int(time.time())}")
    os.makedirs(runs_dir, exist_ok=True)
    result["artifacts_dir"] = runs_dir

    # Recon (Option A): never place the order; just map the flow, then write a skill.
    if target.get("recon"):
        target["stop_before_pay"] = True

    vault = Vault()
    if target.get("login_domain"):
        vault.for_login(target["login_domain"])

    planner = Planner()
    browser = Browser()
    browser.live_frame_path = os.path.join(runs_dir, "live.jpg")
    history = []
    trace = []
    milestones = []
    last_milestone = None
    prev_sig, repeats = None, 0
    last_notes = ""
    # Non-secret user preferences (delivery/payment method, etc.) — plaintext to the
    # planner so it picks the matching option. Set via HARNESS_PREFS_JSON.
    prefs_text = ""
    _pref_raw = os.getenv("HARNESS_PREFS_JSON")
    if _pref_raw:
        try:
            prefs_text = "; ".join(f"{k}: {v}" for k, v in json.loads(_pref_raw).items() if v)
        except (ValueError, TypeError):
            prefs_text = ""

    # Trajectory cache: replay a prior winning action sequence to skip planner
    # (LLM) calls on steps that still match; miss -> self-heal via the planner.
    use_traj = os.getenv("USE_TRAJECTORY", "1") != "0"
    traj = traj_mod.load(target["url"]) if use_traj else None
    ti, cache_hits, replay_on, recorded = 0, 0, bool(traj), []
    if traj:
        print(f"[cache] loaded trajectory: {len(traj)} steps")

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
                result.update(outcome="handoff", reason=reason, steps=step)
                break

            # OBSERVE  (screenshot goes to the planner too — vision, like a browser harness)
            try:
                state = observe(browser.page)
            except Exception as e:
                # Transient page state (blank page mid-navigation, body null, target
                # detached) — settle and re-observe next step instead of crashing.
                print(f"  [observe error] {repr(e)[:120]} — settling & retrying")
                browser.settle()
                continue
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
            page_render = render_for_planner(state)
            action = None
            from_cache = False
            if replay_on and traj and ti < len(traj):
                cand = traj_mod.action_from_cache(traj[ti], state["elements"])
                if cand is not None:
                    action, from_cache, ti = cand, True, ti + 1
                    cache_hits += 1
                else:
                    replay_on = False
                    print(f"[cache] miss at step {step} -> self-heal via planner")
            if action is None:
                action = planner.next_action(
                    target["goal"], target["stop_before_pay"],
                    page_render, vault.planner_keys(), history,
                    screenshot_png=png, site_notes=notes, preferences=prefs_text,
                )
            safe = {k: v for k, v in action.items() if k != "text" or "{{" in str(v)}
            print(f"[step {step}]{' [cache]' if from_cache else ''} {json.dumps(safe)}")
            history.append(safe)
            trace.append({"step": step, "url": state.get("url", ""), "render": page_render, "action": safe})
            if action.get("action") not in ("done", "handoff"):
                recorded.append(traj_mod.record_step(action, state["elements"]))

            # MILESTONE tracking: surface checkout progress for the caller/UI.
            m = action.get("milestone")
            if m and m != last_milestone:
                last_milestone = m
                milestones.append(m)
                print(f"[milestone] {m}")
            try:
                with open(os.path.join(runs_dir, "status.json"), "w", encoding="utf-8") as f:
                    json.dump({"milestone": last_milestone, "reached": milestones,
                               "step": step, "reason": action.get("reason") or "",
                               "cache_hits": cache_hits, "planner_calls": planner.calls,
                               "tokens": planner.tokens["total"], "cost_usd": _cost_usd(planner.tokens)}, f)
            except Exception:
                pass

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
                result.update(outcome="stuck", reason=f"Repeated the same action without visible progress ({sig}).", steps=step)
                break

            # Regressive-navigation guard: once checkout has advanced to the
            # delivery/payment step, a goto back to the cart or login page only
            # restarts an endless loop (seen on x-kom when the required regulamin
            # box is left unchecked and the planner "restarts" instead of fixing
            # it). Block that goto, drop it from the recorded trajectory, and nudge
            # the planner to finish the current step in place.
            if action.get("action") == "goto" and any(
                m in ("delivery", "address", "payment", "review", "summary") for m in milestones
            ):
                _u = (action.get("url") or "").lower()
                if any(k in _u for k in ("koszyk", "logowanie", "login", "/cart", "basket")):
                    print(f"[guard] blocked regressive goto -> {_u[:70]}")
                    if recorded and recorded[-1].get("action") == "goto":
                        recorded.pop()
                    history.append({"note": "Do NOT navigate back to the cart or login page — you are "
                                    "already on the delivery & payment step. Finish it HERE: make sure the "
                                    "required 'Akceptuję regulamin sklepu' checkbox is CHECKED, then click "
                                    "'Przejdź do podsumowania'."})
                    browser.settle()
                    continue

            if action.get("action") == "done":
                browser.screenshot(os.path.join(runs_dir, f"{step:02d}-done.png"))
                print(f"[done] {action.get('reason','')}")
                result.update(outcome="done", reason=action.get("reason", ""), steps=step)
                break
            if action.get("action") == "handoff":
                browser.screenshot(os.path.join(runs_dir, f"{step:02d}-handoff.png"))
                print(f"[handoff] {action.get('reason','')}")
                result.update(outcome="handoff", reason=action.get("reason", ""), steps=step)
                break

            # ACT
            try:
                act(browser, action, vault)
            except Exception as e:
                print(f"  [act error] {repr(e)[:160]} — re-observing")
        else:
            print("[stop] hit max_steps without a terminal state.")
            result.update(outcome="max_steps", reason="Hit the step cap without reaching a terminal state.",
                          steps=target["max_steps"])

        result["tokens"] = planner.tokens
        result["planner_calls"] = planner.calls
        result["milestones"] = milestones
        result["cost_usd"] = _cost_usd(planner.tokens)
        print(f"[tokens] planner calls={planner.calls} total={planner.tokens['total']} "
              f"(in={planner.tokens['in']} out={planner.tokens['out']}) ~${result['cost_usd']}")
        print(f"[artifacts] screenshots in {runs_dir}/")
    finally:
        browser.close()

    result["cache_hits"] = cache_hits
    result["traj_steps"] = len(traj or [])
    try:
        with open(os.path.join(runs_dir, "trace.json"), "w", encoding="utf-8") as f:
            json.dump(trace, f, ensure_ascii=False)
    except Exception:
        pass
    if use_traj and result.get("outcome") == "done" and recorded:
        try:
            p = traj_mod.save(target["url"], recorded)
            if p:
                print(f"[cache] saved trajectory: {len(recorded)} steps -> {p}")
        except Exception as e:
            print(f"[cache] save failed: {repr(e)[:120]}")

    if target.get("recon"):
        try:
            with open(os.path.join(runs_dir, "trace.json"), "w", encoding="utf-8") as f:
                json.dump(trace, f)
        except Exception:
            pass
        try:
            path = generate_skill(_host(target["url"]), target["url"], trace)
            if path:
                print(f"[skillgen] wrote {path} ({len(trace)} steps observed)")
                result["skill_path"] = path
            else:
                print("[skillgen] no skill written (empty trace/output)")
        except Exception as e:
            print(f"[skillgen] failed: {repr(e)[:160]}")
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", help="name from targets.yaml")
    ap.add_argument("--url", help="ad-hoc product URL")
    ap.add_argument("--goal", help="ad-hoc goal text")
    ap.add_argument("--stop-before-pay", action="store_true")
    ap.add_argument("--max-steps", type=int, default=40)
    ap.add_argument("--engine", choices=["camoufox", "chromium", "firefox"])
    ap.add_argument("--run-id", dest="run_id",
                    help="fixed name for the runs/<id> artifacts dir (lets a backend stream the live preview)")
    ap.add_argument("--recon", action="store_true",
                    help="recon pass: drive to checkout (never pay), then write skills/<host>.md")
    ap.add_argument("--json", action="store_true",
                    help="emit a machine-readable __HARNESS_RESULT__ line for a calling backend")
    args = ap.parse_args()
    if not args.target and not args.url:
        ap.error("pass --target NAME or --url URL")
    result = run(load_target(args), engine=args.engine)
    if args.json:
        print("__HARNESS_RESULT__ " + json.dumps(result or {}))


if __name__ == "__main__":
    main()
