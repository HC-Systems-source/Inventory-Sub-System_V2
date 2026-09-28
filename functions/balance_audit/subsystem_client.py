"""Sends findings into the Inventory Subsystem (inventory_api /api/system/ingest)."""
import json
import urllib.error
import urllib.request

import audit_config as cfg


class SubsystemClient:
    def __init__(self):
        self.base = cfg.get("SUBSYSTEM_URL").rstrip("/")
        self.secret = cfg.get("SUBSYSTEM_SECRET")
        if not self.base or not self.secret:
            raise RuntimeError("SUBSYSTEM_URL and SUBSYSTEM_SECRET must be set (secrets.json)")

    def _call(self, method, path, payload=None):
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        req = urllib.request.Request(
            self.base + "/api/system" + path, data=data, method=method,
            headers={"Content-Type": "application/json", "x-subsystem-secret": self.secret},
        )
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raise RuntimeError("Subsystem %s %s failed (%s): %s" % (method, path, exc.code, exc.read().decode("utf-8", "replace")[:500]))

    def config(self):
        return self._call("GET", "/ingest/config")

    def start_run(self, run_id, started_at):
        return self._call("POST", "/ingest/runs/start", {"run_id": run_id, "started_at": started_at})

    def send_findings(self, run_id, findings, chunk=200):
        totals = {"created": 0, "updated": 0, "reopened": 0}
        for i in range(0, len(findings), chunk):
            res = self._call("POST", "/ingest/findings", {"run_id": run_id, "findings": findings[i:i + chunk]})
            for k in totals:
                totals[k] += int(res.get(k, 0))
        return totals

    def finish_run(self, run_id, covered_types, status, notes):
        return self._call("POST", "/ingest/runs/finish", {
            "run_id": run_id, "covered_types": covered_types, "status": status, "notes": notes,
        })
