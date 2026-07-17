"""Trajectory cache — record a successful action sequence per host, then REPLAY it
on later runs to skip the planner LLM call on steps that still match (token saver).

Two-tier memory with skills.py:
  - skill (.md)      = semantic playbook, used by the planner to self-heal.
  - trajectory (.json) = the winning action sequence, replayed mechanically here.

Refs (data-agent-ref) change every run, so we never cache them. We cache a stable
DESCRIPTOR per element (testid / name / tag+type+text / href) and, at replay time,
resolve it to the CURRENT ref via a unique match. No unique match -> cache "miss"
-> the caller falls back to the planner (self-heal), and the corrected sequence is
re-recorded on success.
"""
import json
import os
from urllib.parse import urlparse

_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "trajectories")

# Terminal / non-portable actions are never replayed blindly.
_NO_REPLAY = ("done", "handoff", "click_xy")


def _host(url):
    h = (urlparse(url or "").hostname or "").lower().lstrip(".")
    return h[4:] if h.startswith("www.") else h


def _path(host):
    return os.path.join(_DIR, f"{host}.json")


def load(url):
    p = _path(_host(url))
    if not os.path.isfile(p):
        return None
    try:
        with open(p, encoding="utf-8") as f:
            steps = json.load(f)
        return steps or None
    except (ValueError, OSError):
        return None


def save(url, steps):
    host = _host(url)
    if not host or not steps:
        return None
    os.makedirs(_DIR, exist_ok=True)
    p = _path(host)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(steps, f, ensure_ascii=False, indent=1)
    return p


def descriptor(el):
    """Stable fields of an observe element (never the ephemeral ref)."""
    if not el:
        return None
    return {k: el.get(k, "") or "" for k in ("tag", "type", "testid", "name", "text", "href")}


def _find_ref(elements, d):
    """Return the CURRENT ref of the unique element matching descriptor d, else None."""
    if not d:
        return None

    def uniq(cands):
        return cands[0].get("ref") if len(cands) == 1 else None

    if d.get("testid"):
        m = [e for e in elements if e.get("testid") == d["testid"]]
        if len(m) > 1:
            m = [e for e in m if e.get("text") == d.get("text")] or m
        r = uniq(m)
        if r is not None:
            return r
    if d.get("name"):
        r = uniq([e for e in elements if e.get("name") == d["name"]])
        if r is not None:
            return r
    if d.get("text"):
        r = uniq([e for e in elements
                  if e.get("tag") == d.get("tag")
                  and (e.get("type") or "") == (d.get("type") or "")
                  and e.get("text") == d["text"]])
        if r is not None:
            return r
    if d.get("href"):
        r = uniq([e for e in elements if e.get("href") == d["href"]])
        if r is not None:
            return r
    return None


def action_from_cache(cached, elements):
    """Turn a cached step into an executable action for the CURRENT page, or None
    (a miss) if it can't be resolved — caller then self-heals via the planner."""
    kind = cached.get("action")
    if kind in _NO_REPLAY:
        return None
    ms = cached.get("milestone")
    if kind == "goto":
        return {"action": "goto", "url": cached.get("url"), "milestone": ms}
    if kind in ("scroll", "press", "wait"):
        return {"action": kind, "direction": cached.get("direction"), "text": cached.get("text"), "milestone": ms}
    if kind in ("click", "type", "select"):
        ref = _find_ref(elements, cached.get("desc"))
        if ref is None:
            return None
        return {"action": kind, "ref": ref, "text": cached.get("text"), "milestone": ms}
    return None


def record_step(action, elements):
    """Capture a taken action as a replayable step (stable descriptor, no live ref)."""
    step = {
        "action": action.get("action"),
        "text": action.get("text"),
        "direction": action.get("direction"),
        "url": action.get("url"),
        "milestone": action.get("milestone"),
    }
    ref = action.get("ref")
    if ref is not None:
        el = next((e for e in elements if e.get("ref") == ref), None)
        step["desc"] = descriptor(el)
    return step
