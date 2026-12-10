"""Finding routing — architecture Section 10.5.

Which inbox (module) each finding type lands in, whether it locks the SKU,
and the suggested action. "Locks SKU" follows the existing physical process's
"Blocked - Needs Investigation" set (open item 12 — confirm before go-live).
"""

ROUTING = {
    # finding_type:                  (module, blocks_sku, suggested_action)
    "TRANSFER_FROM_NEGATIVE_SOURCE": ("IA", True, "Investigate"),
    "PHANTOM_ADJUSTMENT":            ("IA", True, "Investigate"),
    "DUPLICATE_EARLY_RECEIPT":       ("IA", True, "Corrective IA (-qty), linked to finding"),
    "UNEXPLAINED_DISCREPANCY":       ("IA", True, "Investigate"),
    "NEGATIVE_STOCK":                ("IA", False, "Review; corrective IA if confirmed"),
    "PREORDER_OVERDUE":              ("PO", False, "Follow up / receive PO"),
    "WRONG_WAREHOUSE_SO":            ("IA", False, "Corrective TO, linked to finding"),
    "SO_NOT_PRIMARY_WAREHOUSE":      ("SO", False, "Review — confirm warehouse"),
    "RECEIVING_WAREHOUSE_MISMATCH":  ("IA", False, "Corrective TO, linked to finding"),
    "UNPOSTED_ADJUSTMENT":           ("IA", False, "Re-post"),
    "PO_RECEIVED_NO_BILL":           ("PO", False, "Create Draft Bill"),
    "PO_NOT_RECEIVED":               ("PO", False, "Follow up"),
    "PO_NOT_ISSUED":                 ("PO", False, "Issue to supplier"),
    "PO_BILL_DRAFT_STUCK":           ("PO", False, "Finalize Bill in Zoho"),
    "SR_NO_CREDIT_NOTE":             ("SR", False, "Create Draft Credit Note"),
    "CN_QTY_MISMATCH":               ("SR", False, "Correct manually"),
}


def finalize(raw, run_id, detected_at):
    """Turns a raw check result into the finding format of Section 10.4."""
    ftype = raw["finding_type"].upper()
    if ftype not in ROUTING:
        raise ValueError("Unknown finding_type %s — add it to routing.py" % ftype)
    module, blocks, action = ROUTING[ftype]
    ref_type = raw.get("reference_type", "")
    ref_id = str(raw.get("reference_id", "") or "")
    sku = raw.get("sku", "") or ""
    wh = str(raw.get("warehouse_id", "") or "")
    # Dedup key: finding type + document reference, or SKU + warehouse (Section 10.7).
    if ref_id:
        dedup = "%s|%s|%s" % (ftype, ref_type, ref_id)
    else:
        dedup = "%s|%s|%s" % (ftype, sku or raw.get("item_id", ""), wh)
    return {
        "finding_type": ftype,
        "module": module,
        "sku": sku,
        "item_id": str(raw.get("item_id", "") or ""),
        "warehouse_id": wh,
        "reference_type": ref_type,
        "reference_id": ref_id,
        "reference_no": raw.get("reference_no", ""),
        "evidence": raw.get("evidence", ""),
        "suggested_action": raw.get("suggested_action") or action,
        "blocks_sku": raw.get("blocks_sku", blocks),
        "dedup_key": raw.get("dedup_key") or dedup,
        "run_id": run_id,
        "detected_at": detected_at,
    }
