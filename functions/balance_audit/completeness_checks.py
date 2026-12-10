"""Completeness checks for the PO and SR modules (architecture Sections 9, 10.2).

Each check returns (raw_findings, covered_types). A type is "covered" only if
its scan finished — the subsystem auto-resolves only covered types, so a scan
cut short by an error or the API budget never closes findings by mistake.

VERIFY on the test org: list/detail field names used below
(received_status, billed_status, purchasereceives, bills, salesreturnreceives,
creditnotes, quantity_received). Unknown fields degrade to "not detected",
so run a known bad case on the test org for every type before go-live.

PO_RECEIVED_NO_BILL's warehouse comes straight from the PO's own line_items
(warehouse_id/warehouse_name) -- Zoho already tags each PO line item with the
warehouse it was received into, confirmed live, so no extra purchasereceives
fetch is needed to find it.

PO_NOT_ISSUED reads a PO's approval timestamp from its /comments history feed
("Purchase order approved by {name}.") since Zoho's purchase order object has
no approved_time field of its own -- confirmed live on this org's real data.

PO_BILL_DRAFT_STUCK reads a Bill's created_time from its own detail endpoint
(/bills/{id}) -- the summary already nested in a PO's own `bills` list carries
`status`/`date` but not a time, confirmed live on this org's real data.
"""
import datetime

import audit_config as cfg

MANILA = datetime.timezone(datetime.timedelta(hours=8))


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


def _approved_at(zoho, po_id):
    """When a PO was last approved, and by whom. Zoho's purchase order object
    has no approved_time field of its own -- this only shows up in its
    history/comments feed, as a system comment ("Purchase order approved by
    {name}."), newest first."""
    try:
        comments = zoho.get("/purchaseorders/%s/comments" % po_id).get("comments", [])
    except Exception:
        return None, ""
    for c in comments:
        desc = str(c.get("description", ""))
        idx = desc.lower().find("approved by")
        if idx == -1:
            continue
        try:
            dt = datetime.datetime.strptime("%s %s" % (c.get("date"), c.get("time")), "%Y-%m-%d %I:%M %p")
        except (TypeError, ValueError):
            return None, ""
        return dt, desc[idx + len("approved by"):].strip().rstrip(".")
    return None, ""


def _parse_zoho_dt(value):
    """Zoho's created_time/last_modified_time, e.g. "2026-12-07T10:54:21+0800"."""
    try:
        dt = datetime.datetime.strptime(str(value), "%Y-%m-%dT%H:%M:%S%z")
    except (TypeError, ValueError):
        return None
    return dt.astimezone(MANILA).replace(tzinfo=None)


def check_purchase_orders(zoho, settings, today, now=None):
    bill_days = _setting_int(settings, "po5_bill_days", 7)
    receive_days = _setting_int(settings, "po5_receive_days", 14)
    preorder_days = _setting_int(settings, "preorder_days", 150)
    issue_hours = _setting_int(settings, "po_issue_hours", 24)
    draft_hours = _setting_int(settings, "po_bill_draft_hours", 24)
    lookback = cfg.get_int("SCAN_LOOKBACK_DAYS", 200)
    since = today - datetime.timedelta(days=max(lookback, preorder_days + 30))
    now = now or datetime.datetime.now(MANILA).replace(tzinfo=None)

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
            dated_receives = [(_date(r.get("date")), r) for r in receives if _date(r.get("date"))]
            first_receive, first_receive_row = min(dated_receives, key=lambda x: x[0]) if dated_receives else (None, None)
            if receives and not bills and first_receive and (today - first_receive).days > bill_days:
                receive_wh = ""
                for li in detail.get("line_items") or []:
                    if li.get("warehouse_id"):
                        receive_wh = str(li["warehouse_id"])
                        break
                findings.append({
                    "finding_type": "PO_RECEIVED_NO_BILL",
                    "reference_type": "PO",
                    "reference_id": po["purchaseorder_id"],
                    "reference_no": po.get("purchaseorder_number", ""),
                    "warehouse_id": receive_wh,
                    "evidence": "%s (%s) was first received on %s (%d days ago) and has no linked Bill. Threshold: %d days." % (
                        po.get("purchaseorder_number"), po.get("vendor_name", ""), first_receive.isoformat(),
                        (today - first_receive).days, bill_days),
                })
            continue

        # A Bill already exists for this PO but is still a Zoho draft, older
        # than N hours -- an accountant needs to review/finalize it, not have
        # a brand-new one created.
        if has_bill:
            detail = zoho.get("/purchaseorders/%s" % po["purchaseorder_id"]).get("purchaseorder", {})
            stuck = []
            for b in detail.get("bills") or []:
                if str(b.get("status", "")).lower() != "draft":
                    continue
                bdetail = zoho.get("/bills/%s" % b["bill_id"]).get("bill", {})
                created = _parse_zoho_dt(bdetail.get("created_time"))
                if created is None:
                    continue
                hours = (now - created).total_seconds() / 3600
                if hours > draft_hours:
                    stuck.append((b, hours, bdetail))
            if stuck:
                lines = ["%s created %s, %d hours ago" % (b.get("bill_number"), b.get("date"), int(h)) for b, h, _ in stuck]
                bill_wh = str(stuck[0][2].get("location_id") or "")
                findings.append({
                    "finding_type": "PO_BILL_DRAFT_STUCK",
                    "reference_type": "PO",
                    "reference_id": po["purchaseorder_id"],
                    "reference_no": po.get("purchaseorder_number", ""),
                    "warehouse_id": bill_wh,
                    "evidence": {
                        "message": "%s (%s) has %d draft Bill(s) not yet finalized in Zoho: %s. Threshold: %d hours." % (
                            po.get("purchaseorder_number"), po.get("vendor_name", ""), len(stuck), "; ".join(lines), draft_hours),
                        "bills": lines,
                    },
                })
            continue

        # Approved, but not yet issued to the supplier (within N hours of approval).
        if status == "approved":
            approved_dt, approved_by = _approved_at(zoho, po["purchaseorder_id"])
            if approved_dt:
                hours = (now - approved_dt).total_seconds() / 3600
                if hours > issue_hours:
                    findings.append({
                        "finding_type": "PO_NOT_ISSUED",
                        "reference_type": "PO",
                        "reference_id": po["purchaseorder_id"],
                        "reference_no": po.get("purchaseorder_number", ""),
                        "evidence": {
                            "message": "%s (%s) was approved by %s on %s and still hasn't been issued to the supplier, %d hours later. Threshold: %d hours." % (
                                po.get("purchaseorder_number"), po.get("vendor_name", ""), approved_by or "someone",
                                approved_dt.strftime("%Y-%m-%d %H:%M"), hours, issue_hours),
                            "approved_at": approved_dt.strftime("%Y-%m-%d %H:%M"),
                            "approved_by": approved_by,
                            "hours_since_approval": int(hours),
                        },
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
    return findings, ["PO_RECEIVED_NO_BILL", "PO_NOT_RECEIVED", "PREORDER_OVERDUE", "PO_NOT_ISSUED", "PO_BILL_DRAFT_STUCK"]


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
            returned, names = {}, {}
            for line in detail.get("line_items", []) or []:
                iid = str(line.get("item_id"))
                returned[iid] = returned.get(iid, 0) + float(line.get("quantity", 0) or 0)
                if line.get("name"):
                    names[iid] = line.get("name")
            credited = {}
            for cn in credit_notes:
                cn_detail = zoho.get("/creditnotes/%s" % cn["creditnote_id"]).get("creditnote", {})
                if str(cn_detail.get("status", "")).lower() == "void":
                    continue
                for line in cn_detail.get("line_items", []) or []:
                    iid = str(line.get("item_id"))
                    credited[iid] = credited.get(iid, 0) + float(line.get("quantity", 0) or 0)
                    if iid not in names and line.get("name"):
                        names[iid] = line.get("name")
            diffs = ["%s returned %g, credited %g" % (names.get(i, "item %s" % i), returned.get(i, 0), credited.get(i, 0))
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
