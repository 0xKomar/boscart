"""Discover adapter over pepper.pl — REAL structured offers, no bot wall.

pepper.pl is a deals *aggregator*, not a checkout target, so its search + RSS are
plain-HTTP accessible (verified: HTTP 200, no Cloudflare/DataDome challenge). We
extract structured offers (title, price, merchant, deal url) for the agent's
Discover step, and can follow a deal's cloaked link out to the live merchant
product page — useful for a Trust check (is the deal still live / price current?).

Stdlib only (urllib) so there's no dependency and nothing to bot-detect.
The offer *list* is real; the actual purchase is handled downstream by the agent
rail (mock/x402/stripe) — this module never touches checkout.
"""
import html as ihtml
import re
import ssl
import urllib.parse
import urllib.request

from .models import Offer

_UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
       "(KHTML, like Gecko) Chrome/125.0 Safari/537.36")
_CTX = ssl.create_default_context()
_EUR_PLN = 4.3  # rough fixed rate, demo only

_ANCHOR_RE = re.compile(
    r'<a\b[^>]*class="[^"]*thread-title[^"]*"[^>]*title="([^"]*)"[^>]*href="([^"]*)"',
    re.IGNORECASE)
_ID_RE = re.compile(r'-(\d+)(?:[/?#]|$)')
_MERCHANT_SLUG_RE = re.compile(r'-at-([a-z0-9][a-z0-9-]*?)-\d+(?:[/?#]|$)', re.IGNORECASE)
_MERCHANT_TITLE_RE = re.compile(r'@\s*([A-Za-z][\w.\-]+)')
_PRICE_PLN_RE = re.compile(r'(\d[\d\s]*(?:[.,]\d{1,2})?)\s*(?:zł|zl|pln)\b', re.IGNORECASE)
_PRICE_EUR_RE = re.compile(r'(\d[\d\s]*(?:[.,]\d{1,2})?)\s*(?:€|eur)\b', re.IGNORECASE)


def _get(url, timeout=20):
    req = urllib.request.Request(url, headers={
        "User-Agent": _UA,
        "Accept-Language": "pl-PL,pl;q=0.9,en;q=0.8",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    })
    r = urllib.request.urlopen(req, timeout=timeout, context=_CTX)
    return r, r.read().decode("utf-8", "replace")


def _to_float(s):
    return float(s.replace(" ", "").replace(",", "."))


def _parse_price_pln(title):
    """Pepper titles usually embed the deal price. Take the last price-like token
    (the deal price tends to come after specs), normalizing EUR -> PLN."""
    m = list(_PRICE_PLN_RE.finditer(title))
    if m:
        return round(_to_float(m[-1].group(1)), 2)
    m = list(_PRICE_EUR_RE.finditer(title))
    if m:
        return round(_to_float(m[-1].group(1)) * _EUR_PLN, 2)
    return None


def _merchant(title, url):
    m = _MERCHANT_SLUG_RE.search(url)          # slug: ...-at-x-kom-1312792
    if m:
        return m.group(1).replace("-", " ")
    m = _MERCHANT_TITLE_RE.search(title)       # title: "... @x-kom" / "... @Allegro"
    if m:
        return m.group(1)
    return None


def search_offers(query, limit=10):
    """Return real structured offers from pepper.pl search."""
    url = "https://www.pepper.pl/search?q=" + urllib.parse.quote(query)
    _, page = _get(url)
    offers, seen = [], set()
    for raw_title, href in _ANCHOR_RE.findall(page):
        title = ihtml.unescape(raw_title).strip()
        idm = _ID_RE.search(href)
        oid = idm.group(1) if idm else href.rstrip("/").rsplit("/", 1)[-1]
        if oid in seen:
            continue
        seen.add(oid)
        offers.append(Offer(
            id=oid, title=title, url=href,
            price=_parse_price_pln(title), currency="PLN",
            merchant=_merchant(title, href),
        ))
        if len(offers) >= limit:
            break
    return offers


def resolve_merchant_url(offer):
    """Follow the deal's cloaked link out to the live merchant product URL.
    Returns the final URL after redirects, or None if the merchant blocked us."""
    oid = offer.id if isinstance(offer, Offer) else str(offer)
    try:
        r, _ = _get(f"https://www.pepper.pl/visit/threadmain/{oid}", timeout=25)
        return r.url
    except Exception:
        return None
