"""Physical-process checks — PLUG-IN POINT for the existing Balance Audit code.

Architecture Section 10.3: the detection logic of the existing physical
process (Stages 0-3) is reused as-is. That code is not in this repository, so
this module is the adapter it plugs into:

  1. Copy the existing Stage 0-3 Python files into this folder.
  2. In run_physical_checks(), call them, passing `zoho` (read-only client,
     zoho.get / zoho.list_all) instead of their old data loader.
  3. Convert each result to a dict with these keys (module / blocks_sku /
     suggested_action are filled in from routing.py automatically):

        finding_type   one of: TRANSFER_FROM_NEGATIVE_SOURCE, PHANTOM_ADJUSTMENT,
                       DUPLICATE_EARLY_RECEIPT, UNEXPLAINED_DISCREPANCY,
                       NEGATIVE_STOCK, WRONG_WAREHOUSE_SO,
                       RECEIVING_WAREHOUSE_MISMATCH
        sku, item_id, warehouse_id     (warehouse blank for org-wide findings)
        reference_type, reference_id, reference_no   (the Zoho document, if any)
        evidence       plain language plus the numbers

  4. Add each finding type you actually scanned to `covered` — only covered
     types are auto-resolved when no longer detected.

Stages 4 and 5 of the old process are replaced by the subsystem's modules,
and Migration Mismatch does not apply in the new account (Section 10.2).
"""


def run_physical_checks(zoho, settings, today):
    findings = []
    covered = []
    # Example once the existing code is copied in:
    #
    #   from stage_1_negative_stock import detect_negative_stock
    #   for r in detect_negative_stock(zoho):
    #       findings.append({"finding_type": "NEGATIVE_STOCK", "sku": r.sku,
    #                        "item_id": r.item_id, "warehouse_id": r.warehouse_id,
    #                        "evidence": "Stock on Hand is %s" % r.qty})
    #   covered.append("NEGATIVE_STOCK")
    return findings, covered
