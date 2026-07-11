"""Loads vault.json and flattens it into dotted keys the planner can reference as
{{vault.key}} placeholders. Secret VALUES are only ever substituted at action time
(see harness/act.py) — they never reach the LLM.
"""
import json
import os
from urllib.parse import urlparse


class Vault:
    def __init__(self, path="vault.json"):
        if not os.path.exists(path):
            raise FileNotFoundError(
                f"{path} not found. Copy vault.example.json -> vault.json and fill it in."
            )
        with open(path) as f:
            self.data = json.load(f)
        self._flat = {}
        for k, v in self.data.get("profile", {}).items():
            self._flat[k] = v
        for k, v in self.data.get("sandbox_card", {}).items():
            self._flat[k] = v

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
