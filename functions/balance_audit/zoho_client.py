"""Read-only Zoho Inventory client (standard library only — no pip installs).

Balance Audit never writes to Zoho (architecture Section 10.1): this client
only exposes GET. A call budget protects the plan's daily API quota
(Section 12 open item) — when it runs out, the scan stops and the run is
reported as PARTIAL so nothing is auto-resolved from an incomplete scan.
"""
import json
import time
import urllib.error
import urllib.parse
import urllib.request

import audit_config as cfg


class BudgetExceeded(Exception):
    pass


class ZohoReadClient:
    def __init__(self):
        self.base = cfg.get("ZOHO_INVENTORY_BASE", "https://www.zohoapis.com/inventory/v1")
        self.accounts = cfg.get("ZOHO_ACCOUNTS_URL", "https://accounts.zoho.com")
        self.org_id = cfg.get("ZOHO_ORG_ID")
        self.max_calls = cfg.get_int("MAX_API_CALLS", 1200)
        self.min_gap = cfg.get_float("MIN_SECONDS_BETWEEN_CALLS", 0.6)
        self.calls = 0
        self._token = None
        self._token_expiry = 0
        self._last_call = 0.0
        if not self.org_id:
            raise RuntimeError("ZOHO_ORG_ID is not set (secrets.json)")

    def _access_token(self):
        if self._token and time.time() < self._token_expiry:
            return self._token
        params = urllib.parse.urlencode({
            "refresh_token": cfg.get("ZOHO_REFRESH_TOKEN"),
            "client_id": cfg.get("ZOHO_CLIENT_ID"),
            "client_secret": cfg.get("ZOHO_CLIENT_SECRET"),
            "grant_type": "refresh_token",
        })
        req = urllib.request.Request(self.accounts + "/oauth/v2/token?" + params, method="POST")
        with urllib.request.urlopen(req, timeout=30) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        if "access_token" not in body:
            raise RuntimeError("Zoho token refresh failed: %s" % body.get("error", body))
        self._token = body["access_token"]
        self._token_expiry = time.time() + int(body.get("expires_in", 3600)) - 300
        return self._token

    def get(self, path, **query):
        if self.calls >= self.max_calls:
            raise BudgetExceeded("MAX_API_CALLS (%d) reached" % self.max_calls)
        wait = self.min_gap - (time.time() - self._last_call)
        if wait > 0:
            time.sleep(wait)
        query["organization_id"] = self.org_id
        url = "%s%s?%s" % (self.base, path, urllib.parse.urlencode({k: v for k, v in query.items() if v not in (None, "")}))
        req = urllib.request.Request(url, headers={"Authorization": "Zoho-oauthtoken " + self._access_token()})
        self.calls += 1
        self._last_call = time.time()
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                body = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")
            raise RuntimeError("Zoho GET %s failed (%s): %s" % (path, exc.code, detail[:500]))
        if body.get("code", 0) != 0:
            raise RuntimeError("Zoho GET %s failed: %s" % (path, body.get("message")))
        return body

    def list_all(self, path, key, max_pages=50, **query):
        """Pages through a list endpoint (200 per page)."""
        out = []
        for page in range(1, max_pages + 1):
            body = self.get(path, page=page, per_page=200, **query)
            out.extend(body.get(key, []))
            if not body.get("page_context", {}).get("has_more_page"):
                break
        return out
