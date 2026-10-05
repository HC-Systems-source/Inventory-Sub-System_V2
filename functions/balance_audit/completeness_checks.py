"""Completeness checks for the PO and SR modules (architecture Sections 9, 10.2).

Each check returns (raw_findings, covered_types). A type is "covered" only if
its scan finished — the subsystem auto-resolves only covered types, so a scan
cut short by an error or the API budget never closes findings by mistake.

VERIFY on the test org: list/detail field names used below
(received_status, billed_status, purchasereceives, bills, salesreturnreceives,
creditnotes, quantity_received). Unknown fields degrade to "not detected",
so run a known bad case on the test org for every type before go-live.
"""
import datetime

import audit_config as cfg


def _date(value):
    try:
        return datetime.date.fromisoformat(str(value)[:10])
    except (TypeError, ValueError):
        return None


def _age(value, today):
    d = _date(value)
    return (today - d).days if d else None


def _setting_int(settings, key, default):
    """A threshold an Admin typed. Anything that is not a number falls back to
    the default, so one bad value in Settings cannot stop the nightly run."""
    try:
        value = (settings or {}).get(key)
        return default if value in (None, "") else int(float(value))
    except (TypeError, ValueError):
        return default


def _is_preorder(po):
    field = cfg.get("PREORDER_PO_FIELD")
    wanted = cfg.get("PREORDER_PO_VALUE")
    if not field or not wanted:
        return False
    if str(po.get(field, "")).strip().lower() == wanted.strip().lower():
        return True
    for cf in po.get("custom_fields", []) or []:
        if cf.get("api_name") == field or cf.get("placeholder") == field:
            if str(cf.get("value", "")).strip().lower() == wanted.strip().lower():
                return True
    return False


def check_purchase_orders(zoho, settings, today):
    bill_days = _setting_int(settings, "po5_bill_days", 7)
    receive_days = _setting_int(settings, "po5_receive_days", 14)
    preorder_days = _setting_int(settings, "preorder_days", 150)
    lookback = cfg.get_int("SCAN_LOOKBACK_DAYS", 200)
    since = today - datetime.timedelta(days=max(lookback, preorder_days + 30))

    findings = []
    pos = zoho.list_all("/purchaseorders", "purchaseorders", date_start=since.isoformat())
    for po in pos:
        status = str(po.get("status", "")).lower()
        if status in ("draft", "cancelled", "void"):
            continue
        po_age = _age(po.get("date"), today)
        if po_age is None:
            continue
        received_status = str(po.get("received_status", "")).lower()
        billed_status = str(po.get("billed_status", "")).lower()
        has_receive = status in ("partially_received", "received") or received_status in ("received", "partially_received")
        has_bill = status == "billed" or billed_status in ("billed", "partially_billed")

        # PO-5: received, no linked Bill, older than N days -> Create Draft Bill.
        if has_receive and not has_bill:
            detail = zoho.get("/purchaseorders/%s" % po["purchaseorder_id"]).get("purchaseorder", {})
            receives = detail.get("purchasereceives") or []
            bills = detail.get("bills") or []
            first_receive = min([_date(r.get("date")) for r in receives if _date(r.get("date"))] or [None]) if receives else None
            if receives and not bills and first_receive and (today - first_receive).days > bill_days:
                findings.append({
                    "finding_type": "PO_RECEIVED_NO_BILL",
                    "reference_type": "PO",
                    "reference_id": po["purchaseorder_id"],
                    "reference_no": po.get("purchaseorder_number", ""),
                    "evidence": "%s (%s) was first received on %s (%d days ago) and has no linked Bill. Threshold: %d days." % (
                        po.get("purchaseorder_number"), po.get("vendor_name", ""), first_receive.isoformat(),
                        (today - first_receive).days, bill_days),
                })
            continue

        # Not received at all.
        if status in ("issued", "open") and not has_receive and not has_bill:
            if _is_preorder(po):
                if po_age > preorder_days:
                    findings.append({
                        "finding_type": "PREORDER_OVERDUE",
                        "reference_type": "PO",
                        "reference_id": po["purchaseorder_id"],
                        "reference_no": po.get("purchaseorder_number", ""),
                        "evidence": "Pre-order %s (%s) dated %s is %d days old, past the %d-day window, never received or billed." % (
                            po.get("purchaseorder_number"), po.get("vendor_name", ""), po.get("date"), po_age, preorder_days),
                    })
            elif po_age > receive_days:
                findings.append({
                    "finding_type": "PO_NOT_RECEIVED",
                    "reference_type": "PO",
                    "reference_id": po["purchaseorder_id"],
                    "reference_no": po.get("purchaseorder_number", ""),
                    "evidence": "%s (%s) dated %s is %d days old with no Purchase Receive. Threshold: %d days." % (
                        po.get("purchaseorder_number"), po.get("vendor_name", ""), po.get("date"), po_age, receive_days),
                })
    return findings, ["PO_RECEIVED_NO_BILL", "PO_NOT_RECEIVED", "PREORDER_OVERDUE"]


def check_sales_returns(zoho, settings, today):
    sr_days = _setting_int(settings, "sr2_days", 7)
    lookback = cfg.get_int("SCAN_LOOKBACK_DAYS", 200)
    since = today - datetime.timedelta(days=lookback)

    findings = []
    returns = zoho.list_all("/salesreturns", "salesreturns", date_start=since.isoformat())
    for sr in returns:
        status = str(sr.get("status", sr.get("salesreturn_status", ""))).lower()
        if status in ("draft", "cancelled", "void", "declined"):
            continue
        detail = zoho.get("/salesreturns/%s" % sr["salesreturn_id"]).get("salesreturn", {})
        receives = detail.get("salesreturnreceives") or detail.get("receives") or []
        credit_notes = detail.get("creditnotes") or []
        received = bool(receives) or "received" in status
        number = detail.get("salesreturn_number", sr.get("salesreturn_number", ""))

        if received and not credit_notes:
            received_on = min([_date(r.get("date")) for r in receives if _date(r.get("date"))] or [_date(detail.get("date"))])
            age = (today - received_on).days if received_on else None
            if age is not None and age > sr_days:
                findings.append({
                    "finding_type": "SR_NO_CREDIT_NOTE",
                    "reference_type": "SR",
                    "reference_id": sr["salesreturn_id"],
                    "reference_no": number,
                    "evidence": "Sales Return %s (%s) was received %d days ago and has no Credit Note. Threshold: %d days." % (
                        number, detail.get("customer_name", ""), age, sr_days),
                })
            continue

        if credit_notes:
            returned = {}
            for line in detail.get("line_items", []) or []:
                returned[str(line.get("item_id"))] = returned.get(str(line.get("item_id")), 0) + float(line.get("quantity", 0) or 0)
            credited = {}
            for cn in credit_notes:
                cn_detail = zoho.get("/creditnotes/%s" % cn["creditnote_id"]).get("creditnote", {})
                if str(cn_detail.get("status", "")).lower() == "void":
                    continue
                for line in cn_detail.get("line_items", []) or []:
                    credited[str(line.get("item_id"))] = credited.get(str(line.get("item_id")), 0) + float(line.get("quantity", 0) or 0)
            diffs = ["item %s returned %g, credited %g" % (i, returned.get(i, 0), credited.get(i, 0))
                     for i in sorted(set(returned) | set(credited)) if abs(returned.get(i, 0) - credited.get(i, 0)) > 1e-9]
            if diffs:
                findings.append({
                    "finding_type": "CN_QTY_MISMATCH",
                    "reference_type": "SR",
                    "reference_id": sr["salesreturn_id"],
                    "reference_no": number,
                    "evidence": "Credit Note quantity differs from the returned quantity on %s: %s." % (number, "; ".join(diffs)),
                })
    return findings, ["SR_NO_CREDIT_NOTE", "CN_QTY_MISMATCH"]


def check_draft_adjustments(zoho, settings, today):
    lookback = cfg.get_int("SCAN_LOOKBACK_DAYS", 200)
    since = today - datetime.timedelta(days=lookback)
    findings = []
    # Zoho rejects filter_by=Status.Draft here ("Given filter is not configured",
    # seen on the test org), so every adjustment is listed and drafts are picked below.
    adjs = zoho.list_all("/inventoryadjustments", "inventory_adjustments", date_start=since.isoformat())
    for a in adjs:
        if str(a.get("status", "")).lower() != "draft":
            continue
        findings.append({
            "finding_type": "UNPOSTED_ADJUSTMENT",
            "reference_type": "IA",
            "reference_id": a.get("inventory_adjustment_id"),
            "reference_no": a.get("reference_number", ""),
            "evidence": "Inventory Adjustment %s dated %s is still a draft (reason: %s)." % (
                a.get("reference_number") or a.get("inventory_adjustment_id"), a.get("date"), a.get("reason", "")),
        })
    return findings, ["UNPOSTED_ADJUSTMENT"]


CHECKS = [check_purchase_orders, check_sales_returns, check_draft_adjustments]
