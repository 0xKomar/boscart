"""Per-domain 'skills' — durable, site-specific playbooks the planner consults.

Inspired by browser-harness domain-skills: capture the *stable shape* of a site
(consent button, guest-checkout path, size-picker behaviour, which gates force a
handoff) — NOT pixel coordinates or task narration. When the agent is on a host
with a matching skill file, its notes are injected into the planner prompt so it
reacts correctly instead of re-deriving the approach and tripping on edge cases.

Add a site: drop `skills/<host>.md` (e.g. `skills/euro.com.pl.md`). Matching is by
host suffix, so `skills/allegro.pl.md` also covers `allegro.pl` subdomains.
"""
import os
from urllib.parse import urlparse

_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "skills")


def _host(url):
    h = (urlparse(url or "").hostname or "").lower().lstrip(".")
    return h[4:] if h.startswith("www.") else h


def notes_for(url, max_chars=4000):
    """Return the site playbook text for this URL's host, or the generic default."""
    host = _host(url)
    if not host or not os.path.isdir(_DIR):
        return ""
    files = [f for f in os.listdir(_DIR) if f.endswith(".md") and f != "_default.md"]
    # exact host first, then the longest suffix match (most specific wins)
    exact = f"{host}.md"
    ordered = ([exact] if exact in files else []) + sorted(
        (f for f in files if host.endswith(f[:-3])), key=len, reverse=True)
    for name in ordered:
        p = os.path.join(_DIR, name)
        if os.path.isfile(p):
            return open(p, encoding="utf-8").read().strip()[:max_chars]
    d = os.path.join(_DIR, "_default.md")
    return open(d, encoding="utf-8").read().strip()[:max_chars] if os.path.isfile(d) else ""
