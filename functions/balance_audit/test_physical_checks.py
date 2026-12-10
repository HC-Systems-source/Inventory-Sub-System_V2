"""Offline test for the physical-process checks — no Zoho, no network.

    cd functions/balance_audit
    python test_physical_checks.py

A fake Zoho answers with one of each bad case plus clean records that must stay
quiet. It is the same shape as the smoke test on the Node side: it proves the
rules, not Zoho's field names (those are proved by `python run_local.py`
against the test org).
"""
import datetime
import os
import sys

import physical_checks as pc
from routing import finalize

TODAY = datetime.date(2026, 10, 5)
NOW = datetime.datetime(2026, 10, 5, 12, 0, 0)
WH1, WH2 = "100", "200"

ITEMS = [
    # Negative in WH1, positive overall.
    {"item_id": "I-NEG", "sku": "SKU-NEG", "name": "Pendant", "stock_on_hand": 3,
     "locations": [{"location_id": WH1, "location_stock_on_hand": -2},
                   {"location_id": WH2, "location_stock_on_hand": 5}]},
    # Warehouses add up to 4, Zoho says 5.
    {"item_id": "I-SUM", "sku": "SKU-SUM", "name": "Chandelier", "stock_on_hand": 5,
     "locations": [{"location_id": WH1, "location_stock_on_hand": 2},
                   {"location_id": WH2, "location_stock_on_hand": 2}]},
    # Clean: everything agrees.
    {"item_id": "I-OK", "sku": "SKU-OK", "name": "Lamp", "stock_on_hand": 10,
     "locations": [{"location_id": WH1, "location_stock_on_hand": 10},
                   {"location_id": WH2, "location_stock_on_hand": 0}]},
]

LOCATIONS = [
    {"location_id": WH1, "location_name": "Head Office", "is_storage_location_enabled": True, "is_primary": True},
    {"location_id": WH2, "location_name": "Warehouse QC", "is_storage_location_enabled": True},
]

TRANSFERS = [
    # Moved an item out of a warehouse that is now negative.
    {"transfer_order_id": "T-1", "transfer_order_number": "TO-20260930-000001", "date": "2026-09-30",
     "status": "transferred", "from_location_id": WH1, "to_location_id": WH2,
     "line_items": [{"item_id": "I-NEG", "sku": "SKU-NEG", "quantity_transfer": 2}]},
    # Clean: source holds plenty.
    {"transfer_order_id": "T-2", "transfer_order_number": "TO-20260930-000002", "date": "2026-09-30",
     "status": "transferred", "from_location_id": WH1, "to_location_id": WH2,
     "line_items": [{"item_id": "I-OK", "sku": "SKU-OK", "quantity_transfer": 1}]},
]

ADJUSTMENTS = [
    # Made in Zoho by hand: no IA-… reference.
    {"inventory_adjustment_id": "A-1", "reference_number": "stock fix", "reason": "Breakage",
     "date": "2026-10-01", "status": "adjusted"},
    # Made by this subsystem, with a reason: must stay quiet.
    {"inventory_adjustment_id": "A-2", "reference_number": "IA-20261001-000123", "reason": "Test count",
     "date": "2026-10-01", "status": "adjusted"},
    # From the subsystem but with no reason at all.
    {"inventory_adjustment_id": "A-3", "reference_number": "IA-20261001-000124", "reason": "",
     "date": "2026-10-01", "status": "adjusted"},
    # A draft is the UNPOSTED_ADJUSTMENT check, not this one.
    {"inventory_adjustment_id": "A-4", "reference_number": "", "reason": "", "date": "2026-10-01",
     "status": "draft"},
]

ADJUSTMENT_DETAIL = {
    "A-1": {"inventory_adjustment_id": "A-1", "location_id": WH1, "created_by_name": "Someone",
            "line_items": [{"item_id": "I-OK", "sku": "SKU-OK", "quantity_adjusted": -4}]},
    "A-3": {"inventory_adjustment_id": "A-3", "location_id": WH2,
            "line_items": [{"item_id": "I-OK", "sku": "SKU-OK", "quantity_adjusted": 1}]},
}

PURCHASE_ORDERS = [
    {"purchaseorder_id": "P-1", "purchaseorder_number": "PO-00010", "date": "2026-09-20",
     "status": "received", "received_status": "received", "vendor_name": "Test Vendor"},
    {"purchaseorder_id": "P-2", "purchaseorder_number": "PO-00011", "date": "2026-09-21",
     "status": "received", "received_status": "received", "vendor_name": "Test Vendor"},
]

PO_DETAIL = {
    # Ordered 5, received 7, and one receipt predates the order.
    "P-1": {"purchaseorder_id": "P-1", "purchaseorder_number": "PO-00010", "date": "2026-09-20",
            "vendor_name": "Test Vendor", "location_id": WH1,
            "line_items": [{"item_id": "I-OK", "sku": "SKU-OK", "quantity": 5, "quantity_received": 7,
                            "location_id": WH1},
                           # A second item on the same order that did not arrive early.
                           {"item_id": "I-NEG", "sku": "SKU-NEG", "quantity": 1, "quantity_received": 1,
                            "location_id": WH1}],
            "purchasereceives": [{"receive_id": "R-1", "receive_number": "PR-1", "date": "2026-09-19"}]},
    # Ordered for Head Office, received into Warehouse QC.
    "P-2": {"purchaseorder_id": "P-2", "purchaseorder_number": "PO-00011", "date": "2026-09-21",
            "vendor_name": "Test Vendor", "location_id": WH1,
            "line_items": [{"item_id": "I-OK", "sku": "SKU-OK", "quantity": 4, "quantity_received": 4,
                            "location_id": WH1}],
            "purchasereceives": [{"receive_id": "R-2", "receive_number": "PR-2", "date": "2026-09-22"}]},
}

PURCHASE_ORDERS.append({"purchaseorder_id": "P-4", "purchaseorder_number": "PO-00013", "date": "2026-09-23",
                        "status": "received", "received_status": "received", "vendor_name": "Test Vendor"})

# Approved, over the 24h default threshold: PO_NOT_ISSUED must flag this.
PURCHASE_ORDERS.append({"purchaseorder_id": "P-5", "purchaseorder_number": "PO-00014", "date": "2026-10-03",
                        "status": "approved", "vendor_name": "Test Vendor"})
# Approved, well within the window: must stay quiet.
PURCHASE_ORDERS.append({"purchaseorder_id": "P-6", "purchaseorder_number": "PO-00015", "date": "2026-10-04",
                        "status": "approved", "vendor_name": "Test Vendor"})
# Approved, but no approval comment on record at all: must degrade quietly, not crash.
PURCHASE_ORDERS.append({"purchaseorder_id": "P-7", "purchaseorder_number": "PO-00016", "date": "2026-10-04",
                        "status": "approved", "vendor_name": "Test Vendor"})
# Billed with a draft Bill created well past the 24h default threshold: must flag.
PURCHASE_ORDERS.append({"purchaseorder_id": "P-8", "purchaseorder_number": "PO-00017", "date": "2026-10-01",
                        "status": "billed", "vendor_name": "Test Vendor"})
# Billed with a draft Bill created recently: must stay quiet.
PURCHASE_ORDERS.append({"purchaseorder_id": "P-9", "purchaseorder_number": "PO-00018", "date": "2026-10-01",
                        "status": "billed", "vendor_name": "Test Vendor"})
# Billed with a Bill that is no longer a draft: must stay quiet regardless of age.
PURCHASE_ORDERS.append({"purchaseorder_id": "P-10", "purchaseorder_number": "PO-00019", "date": "2026-10-01",
                        "status": "billed", "vendor_name": "Test Vendor"})

COMMENTS = {
    "P-5": [{"description": "Purchase order approved by Jane Doe.", "date": "2026-10-04", "time": "6:00 AM"}],
    "P-6": [{"description": "Purchase order approved by Jane Doe.", "date": "2026-10-05", "time": "10:00 AM"}],
}

PO_DETAIL.update({
    "P-8": {"purchaseorder_id": "P-8", "purchaseorder_number": "PO-00017", "vendor_name": "Test Vendor",
            "bills": [{"bill_id": "B-1", "bill_number": "BILL-0001", "status": "draft", "date": "2026-10-03"}]},
    "P-9": {"purchaseorder_id": "P-9", "purchaseorder_number": "PO-00018", "vendor_name": "Test Vendor",
            "bills": [{"bill_id": "B-2", "bill_number": "BILL-0002", "status": "draft", "date": "2026-10-05"}]},
    "P-10": {"purchaseorder_id": "P-10", "purchaseorder_number": "PO-00019", "vendor_name": "Test Vendor",
             "bills": [{"bill_id": "B-3", "bill_number": "BILL-0003", "status": "open", "date": "2026-10-03"}]},
})

BILL_DETAIL = {
    "B-1": {"bill_id": "B-1", "bill_number": "BILL-0001", "status": "draft", "created_time": "2026-10-03T10:00:00+0800", "location_id": WH1},
    "B-2": {"bill_id": "B-2", "bill_number": "BILL-0002", "status": "draft", "created_time": "2026-10-05T10:00:00+0800", "location_id": WH1},
    "B-3": {"bill_id": "B-3", "bill_number": "BILL-0003", "status": "open", "created_time": "2026-10-03T10:00:00+0800", "location_id": WH1},
}

RECEIVE_DETAIL = {
    "R-1": {"receive_id": "R-1", "location_id": WH1,
            "line_items": [{"item_id": "I-OK", "sku": "SKU-OK", "quantity": 7, "location_id": WH1}]},
    "R-2": {"receive_id": "R-2", "location_id": WH2,
            "line_items": [{"item_id": "I-OK", "sku": "SKU-OK", "quantity": 4, "location_id": WH2}]},
}

# Split across warehouses on purpose: 2 to Head Office, 2 to Warehouse QC.
PO_DETAIL["P-4"] = {"purchaseorder_id": "P-4", "purchaseorder_number": "PO-00013", "date": "2026-09-23",
                    "vendor_name": "Test Vendor", "location_id": WH1,
                    "line_items": [{"item_id": "I-OK", "sku": "SKU-OK", "quantity": 2, "quantity_received": 2,
                                    "location_id": WH1},
                                   {"item_id": "I-OK", "sku": "SKU-OK", "quantity": 2, "quantity_received": 2,
                                    "location_id": WH2}],
                    "purchasereceives": [{"receive_id": "R-4", "receive_number": "PR-4", "date": "2026-09-24"}]}
RECEIVE_DETAIL["R-4"] = {"receive_id": "R-4", "location_id": WH2,
                         "line_items": [{"item_id": "I-OK", "sku": "SKU-OK", "quantity": 2, "location_id": WH2}]}

SALES_ORDERS = [
    {"salesorder_id": "S-1", "salesorder_number": "SO-00020", "status": "confirmed", "shipped_status": ""},
    {"salesorder_id": "S-2", "salesorder_number": "SO-00021", "status": "confirmed", "shipped_status": ""},
]

SO_DETAIL = {
    # Takes 5 from Warehouse QC, which holds none, while Head Office holds 10.
    "S-1": {"salesorder_id": "S-1", "salesorder_number": "SO-00020", "customer_name": "Test Customer",
            "location_id": WH2,
            "line_items": [{"item_id": "I-OK", "sku": "SKU-OK", "quantity": 5, "quantity_shipped": 0}]},
    # Takes 5 from Head Office, which holds 10: clean.
    "S-2": {"salesorder_id": "S-2", "salesorder_number": "SO-00021", "customer_name": "Test Customer",
            "location_id": WH1,
            "line_items": [{"item_id": "I-OK", "sku": "SKU-OK", "quantity": 5, "quantity_shipped": 0}]},
}

BINS = {  # (location_id, item_id) -> bins; Head Office holds 10, its bins only 8.
    (WH1, "I-OK"): [{"storage_id": "B-1", "name": "Default Area", "location_id": WH1, "balance_quantity": 8}],
}


class FakeZoho(object):
    """Answers the handful of endpoints the physical checks read."""

    def __init__(self, bins=True):
        self.calls = 0
        self.bins = bins

    def get(self, path, **query):
        self.calls += 1
        if path == "/storagelocations":
            if not self.bins:
                raise RuntimeError("Zoho GET /storagelocations failed: not authorized")
            return {"storage_locations": BINS.get((str(query.get("location_id")), str(query.get("item_id"))), [])}
        if path.startswith("/inventoryadjustments/"):
            return {"inventory_adjustment": ADJUSTMENT_DETAIL.get(path.split("/")[-1], {})}
        if path.endswith("/comments") and path.startswith("/purchaseorders/"):
            return {"comments": COMMENTS.get(path.split("/")[-2], [])}
        if path.startswith("/purchaseorders/"):
            return {"purchaseorder": PO_DETAIL.get(path.split("/")[-1], {})}
        if path.startswith("/purchasereceives/"):
            return {"purchasereceive": RECEIVE_DETAIL.get(path.split("/")[-1], {})}
        if path.startswith("/bills/"):
            return {"bill": BILL_DETAIL.get(path.split("/")[-1], {})}
        if path.startswith("/salesorders/"):
            return {"salesorder": SO_DETAIL.get(path.split("/")[-1], {})}
        if path.startswith("/transferorders/"):
            return {"transfer_order": next((t for t in TRANSFERS if t["transfer_order_id"] == path.split("/")[-1]), {})}
        if path.startswith("/items/"):
            return {"item": next((i for i in ITEMS if i["item_id"] == path.split("/")[-1]), {})}
        raise AssertionError("the checks asked for an endpoint the fake does not know: %s" % path)

    def list_all(self, path, key, **query):
        self.calls += 1
        data = {"/items": ITEMS, "/locations": LOCATIONS, "/transferorders": TRANSFERS,
                "/inventoryadjustments": ADJUSTMENTS, "/purchaseorders": PURCHASE_ORDERS,
                "/salesorders": SALES_ORDERS}
        if path not in data:
            raise RuntimeError("no such list: %s" % path)
        return data[path]


FAILED = []
RUN = []


def check(name, condition, detail=""):
    RUN.append(name)
    print("%s %s%s" % ("PASS" if condition else "FAIL", name, "" if condition else " — %s" % detail))
    if not condition:
        FAILED.append(name)


def types(findings):
    return sorted(f["finding_type"] for f in findings)


def run(settings=None, bins=True):
    zoho = FakeZoho(bins=bins)
    found, covered = pc.run_physical_checks(zoho, settings or {}, TODAY)
    return zoho, found, covered


def main():
    os.environ["SCAN_LOOKBACK_DAYS"] = "200"
    os.environ["PREORDER_PO_FIELD"] = ""
    os.environ["PREORDER_PO_VALUE"] = ""

    zoho, found, covered = run()
    by_type = {}
    for f in found:
        by_type.setdefault(f["finding_type"], []).append(f)

    check("negative stock is found once, in the negative warehouse",
          len(by_type.get("NEGATIVE_STOCK", [])) == 1
          and by_type["NEGATIVE_STOCK"][0]["warehouse_id"] == WH1
          and by_type["NEGATIVE_STOCK"][0]["sku"] == "SKU-NEG", types(found))
    check("the transfer out of the negative warehouse is found, the clean one is not",
          len(by_type.get("TRANSFER_FROM_NEGATIVE_SOURCE", [])) == 1
          and by_type["TRANSFER_FROM_NEGATIVE_SOURCE"][0]["reference_no"] == "TO-20260930-000001",
          types(found))
    phantom = by_type.get("PHANTOM_ADJUSTMENT", [])
    check("both phantom adjustments are found, the clean and the draft one are not",
          len(phantom) == 2
          and sorted(p["reference_id"] for p in phantom) == ["A-1", "A-3"], [p["reference_id"] for p in phantom])
    check("the hand-made adjustment says it bypassed the subsystem",
          "posted straight into Zoho" in next(p for p in phantom if p["reference_id"] == "A-1")["evidence"]["message"])
    check("the adjustment with no reason says so",
          "no reason" in next(p for p in phantom if p["reference_id"] == "A-3")["evidence"]["message"])
    dup = by_type.get("DUPLICATE_EARLY_RECEIPT", [])
    check("over-receipt and early receipt are both found", len(dup) == 2, [d["evidence"]["rule"] for d in dup])
    check("the over-receipt names the extra quantity",
          any(d["evidence"].get("over_by") == "2" for d in dup), [d["evidence"] for d in dup])
    early = [d for d in dup if d["evidence"]["rule"].endswith("(early)")]
    check("the early receipt names only what that receipt brought in, with its warehouse",
          len(early) == 1 and early[0]["sku"] == "SKU-OK" and early[0]["item_id"] == "I-OK"
          and early[0]["warehouse_id"] == WH1, [(e.get("sku"), e.get("item_id")) for e in early])
    check("the other item on the same order is not locked",
          not any(f.get("item_id") == "I-NEG" and f["finding_type"] == "DUPLICATE_EARLY_RECEIPT" for f in found))
    mismatch = by_type.get("RECEIVING_WAREHOUSE_MISMATCH", [])
    check("the receipt into the wrong warehouse is found, the right one is not, and a purchase "
          "order split across two warehouses is not a mismatch",
          len(mismatch) == 1 and mismatch[0]["reference_no"] == "PO-00011"
          and mismatch[0]["warehouse_id"] == WH2, [m["reference_no"] for m in mismatch])
    check("the mismatch carries both warehouse ids, so a corrective transfer can be pre-filled",
          mismatch and mismatch[0]["evidence"].get("ordered_for_id") == WH1
          and mismatch[0]["evidence"].get("received_into_id") == WH2,
          mismatch[0]["evidence"] if mismatch else None)
    wrong_so = by_type.get("WRONG_WAREHOUSE_SO", [])
    check("the sales order on the empty warehouse is found, the other is not",
          len(wrong_so) == 1 and wrong_so[0]["reference_no"] == "SO-00020", [s["reference_no"] for s in wrong_so])
    not_primary = by_type.get("SO_NOT_PRIMARY_WAREHOUSE", [])
    check("the sales order on Warehouse QC is flagged (Head Office is Primary), the one on Head Office is not",
          len(not_primary) == 1 and not_primary[0]["reference_no"] == "SO-00020"
          and not_primary[0]["warehouse_id"] == WH2, [s["reference_no"] for s in not_primary])
    check("it names stock at both the SO's warehouse and the Primary Warehouse",
          not_primary and not_primary[0]["evidence"].get("warehouse_here") == "0"
          and not_primary[0]["evidence"].get("warehouse_at_primary") == "10",
          not_primary[0]["evidence"] if not_primary else None)
    sums = by_type.get("UNEXPLAINED_DISCREPANCY", [])
    check("the item whose warehouses do not add up is found",
          len(sums) == 1 and sums[0]["sku"] == "SKU-SUM", [s["sku"] for s in sums])
    check("every type scanned is reported as covered",
          sorted(covered) == ["DUPLICATE_EARLY_RECEIPT", "NEGATIVE_STOCK", "PHANTOM_ADJUSTMENT",
                              "RECEIVING_WAREHOUSE_MISMATCH", "SO_NOT_PRIMARY_WAREHOUSE",
                              "TRANSFER_FROM_NEGATIVE_SOURCE", "UNEXPLAINED_DISCREPANCY",
                              "WRONG_WAREHOUSE_SO"], sorted(covered))
    check("the clean item never shows up as negative or unbalanced",
          not any(f.get("sku") == "SKU-OK" and f["finding_type"] in ("NEGATIVE_STOCK", "UNEXPLAINED_DISCREPANCY")
                  for f in found))

    # Every finding must survive routing (module, SKU lock, dedup key, action).
    try:
        routed = [finalize(f, "BA-TEST", "2026-10-05 01:00:00") for f in found]
        check("every finding passes routing.finalize", len(routed) == len(found))
        check("phantom adjustments lock the SKU",
              all(r["blocks_sku"] for r in routed if r["finding_type"] == "PHANTOM_ADJUSTMENT"))
        check("dedup keys are unique per finding", len({r["dedup_key"] for r in routed}) == len(routed),
              [r["dedup_key"] for r in routed])
    except ValueError as exc:
        check("every finding passes routing.finalize", False, str(exc))

    # Settings must be able to switch a rule off.
    _, quiet, _ = run({"phantom_outside_subsystem": "false", "discrepancy_sum_check": "false"})
    check("turning off the two optional rules silences exactly those",
          not any(f["finding_type"] == "UNEXPLAINED_DISCREPANCY" for f in quiet)
          and [f["reference_id"] for f in quiet if f["finding_type"] == "PHANTOM_ADJUSTMENT"] == ["A-3"],
          types(quiet))
    _, ignored, _ = run({"phantom_ignore_before": "2026-10-02"})
    check("phantom_ignore_before hides adjustments from before the go-live date",
          not any(f["finding_type"] == "PHANTOM_ADJUSTMENT" for f in ignored), types(ignored))
    _, tolerated, _ = run({"receipt_over_tolerance": "5"})
    check("receipt_over_tolerance hides a small over-receipt",
          len([f for f in tolerated if f["evidence"].get("rule", "").startswith("Duplicate Early-Receipt (over")]) == 0)

    # Pre-order aware: an open pre-order covering the shortfall keeps it quiet.
    os.environ["PREORDER_PO_FIELD"] = "cf_order_type"
    os.environ["PREORDER_PO_VALUE"] = "Pre-Order"
    PURCHASE_ORDERS.append({"purchaseorder_id": "P-3", "purchaseorder_number": "PO-00012",
                            "date": "2026-09-25", "status": "issued", "received_status": "",
                            "cf_order_type": "Pre-Order", "vendor_name": "Test Vendor"})
    PO_DETAIL["P-3"] = {"purchaseorder_id": "P-3", "date": "2026-09-25", "location_id": WH1,
                        "line_items": [{"item_id": "I-NEG", "sku": "SKU-NEG", "quantity": 10,
                                        "quantity_received": 0, "location_id": WH1}],
                        "purchasereceives": []}
    _, preorder, _ = run()
    check("a negative covered by an open pre-order is not reported",
          not any(f["finding_type"] == "NEGATIVE_STOCK" for f in preorder), types(preorder))
    PO_DETAIL["P-3"]["line_items"][0]["quantity"] = 1  # too small to cover the shortfall of 2
    _, small, _ = run()
    check("a pre-order too small to cover the shortfall still reports it",
          len([f for f in small if f["finding_type"] == "NEGATIVE_STOCK"]) == 1, types(small))
    os.environ["PREORDER_PO_FIELD"] = ""
    os.environ["PREORDER_PO_VALUE"] = ""
    PURCHASE_ORDERS.pop()
    PO_DETAIL.pop("P-3")

    # Stock on a transfer that has left but not arrived is in the item total and
    # in no warehouse: it must not be reported as a discrepancy.
    TRANSFERS.append({"transfer_order_id": "T-3", "transfer_order_number": "TO-20261001-000003",
                      "date": "2026-10-01", "status": "in_transit", "from_location_id": WH1,
                      "to_location_id": WH2,
                      "line_items": [{"item_id": "I-SUM", "sku": "SKU-SUM", "quantity_transfer": 1}]})
    _, moving, _ = run()
    check("stock in transit explains the gap and is not reported",
          not any(f["finding_type"] == "UNEXPLAINED_DISCREPANCY" for f in moving), types(moving))
    TRANSFERS[-1]["line_items"][0]["quantity_transfer"] = 3  # more in transit than the gap
    _, over_transit, _ = run()
    check("a gap that in-transit stock does not explain is still reported",
          len([f for f in over_transit if f["finding_type"] == "UNEXPLAINED_DISCREPANCY"]) == 1,
          types(over_transit))
    TRANSFERS.pop()

    # The bin rule: off by default, and never auto-resolving when bins cannot be read.
    _, with_bins, covered_bins = run({"discrepancy_bin_check": "true"})
    bin_findings = [f for f in with_bins if f.get("dedup_key", "").startswith("UNEXPLAINED_DISCREPANCY|BIN")]
    check("the warehouse whose bins do not add up is found, with the bin total as the count",
          len(bin_findings) == 1 and bin_findings[0]["evidence"]["counted"] == 8,
          [f.get("dedup_key") for f in bin_findings])
    _, _, covered_noscope = run({"discrepancy_bin_check": "true"}, bins=False)
    check("when bins cannot be read, the type is not covered (nothing is auto-resolved)",
          "UNEXPLAINED_DISCREPANCY" not in covered_noscope, covered_noscope)

    # The test org's item list carries no per-warehouse stock: it comes from
    # /itemdetails instead, and the scan must still be complete.
    class NoStockOnList(FakeZoho):
        def list_all(self, path, key, **query):
            rows = FakeZoho.list_all(self, path, key, **query)
            if path == "/items":
                return [dict((k, v) for k, v in i.items() if k != "locations") for i in rows]
            return rows

        def get(self, path, **query):
            if path == "/itemdetails":
                wanted = str(query.get("item_ids", "")).split(",")
                self.calls += 1
                return {"items": [i for i in ITEMS if i["item_id"] in wanted]}
            return FakeZoho.get(self, path, **query)

    zoho2 = NoStockOnList()
    found2, covered2 = pc.run_physical_checks(zoho2, {}, TODAY)
    check("stock per warehouse is read from /itemdetails when the list leaves it out",
          len([f for f in found2 if f["finding_type"] == "NEGATIVE_STOCK"]) == 1
          and "NEGATIVE_STOCK" in covered2, covered2)

    # The caps must stop the scan, not fake a clean result.
    os.environ["MAX_DOC_DETAILS"] = "1"
    _, capped, covered_capped = run()
    check("a cap leaves the types it cut short out of covered",
          "RECEIVING_WAREHOUSE_MISMATCH" not in covered_capped, covered_capped)
    os.environ.pop("MAX_DOC_DETAILS")

    from completeness_checks import _setting_int
    check("a settings value that is not a number falls back to the default",
          _setting_int({"po5_bill_days": "seven"}, "po5_bill_days", 7) == 7
          and _setting_int({"po5_bill_days": ""}, "po5_bill_days", 7) == 7
          and _setting_int({}, "po5_bill_days", 7) == 7
          and _setting_int({"po5_bill_days": "9"}, "po5_bill_days", 7) == 9)

    from completeness_checks import check_purchase_orders
    po_found, po_covered = check_purchase_orders(FakeZoho(), {}, TODAY, now=NOW)
    po_not_issued = [f for f in po_found if f["finding_type"] == "PO_NOT_ISSUED"]
    check("PO_NOT_ISSUED flags an approved PO past the 24h default threshold",
          any(f["reference_id"] == "P-5" for f in po_not_issued), po_not_issued)
    check("PO_NOT_ISSUED stays quiet for an approved PO still within the window",
          not any(f["reference_id"] == "P-6" for f in po_not_issued), po_not_issued)
    check("PO_NOT_ISSUED stays quiet (does not crash) when there's no approval comment on record",
          not any(f["reference_id"] == "P-7" for f in po_not_issued), po_not_issued)
    check("PO_NOT_ISSUED is listed as covered", "PO_NOT_ISSUED" in po_covered)

    po_bill_stuck = [f for f in po_found if f["finding_type"] == "PO_BILL_DRAFT_STUCK"]
    check("PO_BILL_DRAFT_STUCK flags a draft bill past the 24h default threshold",
          any(f["reference_id"] == "P-8" for f in po_bill_stuck), po_bill_stuck)
    check("PO_BILL_DRAFT_STUCK stays quiet for a draft bill still within the window",
          not any(f["reference_id"] == "P-9" for f in po_bill_stuck), po_bill_stuck)
    check("PO_BILL_DRAFT_STUCK stays quiet for a bill that is no longer a draft",
          not any(f["reference_id"] == "P-10" for f in po_bill_stuck), po_bill_stuck)
    check("PO_BILL_DRAFT_STUCK is listed as covered", "PO_BILL_DRAFT_STUCK" in po_covered)
    check("PO_BILL_DRAFT_STUCK carries the warehouse the bill was received into",
          next(f["warehouse_id"] for f in po_bill_stuck if f["reference_id"] == "P-8") == WH1, po_bill_stuck)

    print("\n%d check(s) run, %d failed." % (len(RUN), len(FAILED)))
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
