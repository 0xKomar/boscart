"""Loads vault.json and flattens it into dotted keys the planner can reference as
{{vault.key}} placeholders. Secret VALUES are only ever substituted at action time
(see harness/act.py) — they never reach the LLM.
"""
import json
import os
from urllib.parse import urlparse


class Vault:
    def __init__(self, path="vault.json"):
        if os.path.exists(path):
            with open(path) as f:
                self.data = json.load(f)
        elif os.getenv("HARNESS_BUYER_JSON"):
            # A calling backend (e.g. the Next.js purchase route) supplies buyer
            # data via env, so a local vault.json is optional in that mode.
            self.data = {}
        else:
            raise FileNotFoundError(
                f"{path} not found. Copy vault.example.json -> vault.json and fill it in."
            )
        self._flat = {}
        for k, v in self.data.get("profile", {}).items():
            self._flat[k] = v
        for k, v in self.data.get("sandbox_card", {}).items():
            self._flat[k] = v
        # Per-run buyer override injected by the backend (the logged-in account
        # profile). Overrides file values so the harness fills the right user's data.
        raw = os.getenv("HARNESS_BUYER_JSON")
        if raw:
            try:
                for k, v in json.loads(raw).items():
                    if v not in (None, ""):
                        self._flat[k] = v
            except (ValueError, TypeError):
                pass

        # Merchant forms use several expiry formats. Give the planner explicit,
        # preformatted keys so a combined MM/YY input never receives MM/YYYY and
        # truncates 12/2030 into the incorrect value 12/20.
        exp_month = str(self._flat.get("exp_month", "")).zfill(2)
        exp_year = str(self._flat.get("exp_year", ""))
        if exp_month and exp_year:
            self._flat["exp_year_short"] = exp_year[-2:]
            self._flat["card_expiry_mm_yy"] = f"{exp_month}/{exp_year[-2:]}"
            self._flat["card_expiry_mmyy"] = f"{exp_month}{exp_year[-2:]}"

    def for_login(self, url_or_domain):
        """Return {username, password} for a domain, or None."""
        host = urlparse(url_or_domain).netloc or url_or_domain
        host = host.replace("www.", "")
        for domain, creds in self.data.get("logins", {}).items():
            if domain in host or host in domain:
                self._flat["username"] = creds.get("username", "")
                self._flat["password"] = creds.get("password", "")
                return creds
        return None

    def get(self, dotted, default=""):
        return self._flat.get(dotted, default)

    def planner_keys(self):
        """Key NAMES (never values) to advertise to the planner."""
        return sorted(self._flat.keys())
