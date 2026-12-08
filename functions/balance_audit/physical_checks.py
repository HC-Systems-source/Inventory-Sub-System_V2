"""Physical-process checks — architecture Sections 10.2-10.5 (Phase 3).

The original Stage 0-3 code was never handed over, so these six checks are
written new from the finding names in the architecture document. Each rule is
written out above its check in plain words: read it, argue with it, and change
the numbers in Settings -> Findings and Balance Audit. Nothing here writes to
Zoho; every check only reads.

    NEGATIVE_STOCK                 Stock on Hand below zero in a warehouse,
                                   unless an open pre-order purchase order
                                   covers the shortfall ("pre-order aware").
    TRANSFER_FROM_NEGATIVE_SOURCE  a transfer whose source warehouse is now
                                   negative for the item it moved.
    PHANTOM_ADJUSTMENT             a posted Zoho adjustment this subsystem never
                                   made (no IA-... reference), or one posted
                                   with no reason: stock moved with nothing
                                   explaining it.
    DUPLICATE_EARLY_RECEIPT        more received on a purchase order line than
                                   was ordered, or a receipt dated before the
                                   order itself.
    RECEIVING_WAREHOUSE_MISMATCH   a purchase receipt booked into a different
                                   warehouse than the purchase order asked for.
    SO_NOT_PRIMARY_WAREHOUSE       an open sales order assigned to a warehouse
                                   other than the one Zoho marks Primary.
    UNEXPLAINED_DISCREPANCY        Zoho's own numbers disagree: an item total
                                   that is not its warehouses plus what is in
                                   transit, or
                                   (when bin checking is on) a warehouse total
                                   that is not the sum of its bins.

A check that could not finish - the API budget, one of the caps below, or a
field Zoho does not return - leaves its type out of `covered`, so the subsystem
never auto-resolves a finding from an incomplete scan (Section 10.7).

Caps live in catalyst-config.json so they can be raised without a code change:
MAX_ITEM_DETAILS, ITEM_DETAIL_BATCH, MAX_DOC_DETAILS, MAX_BIN_CHECKS,
MAX_SINGLE_ITEM_READS.

VERIFY on the test org, as everywhere else in this folder: the list keys
(transfer_orders, salesorders, purchasereceives), the per-warehouse stock array
on /items, quantity_received on a purchase order line, and location_id on a
receipt line. An unknown field degrades to "not detected", never to a wrong
finding.
"""
import datetime
import re

import audit_config as cfg
from completeness_checks import _is_preorder

# Request numbers this subsystem hands out (IA-20261002-027224).
IA_NUMBER = re.compile(r"^IA-\d{8}-\d{6}$")

# Zoho renamed Warehouses to Locations; orgs answer with one pair or the other.
LOC_KEYS = (
    ("locations", "location_stock_on_hand", "location_id", "location_name"),
    ("warehouses", "warehouse_stock_on_hand", "warehouse_id", "warehouse_name"),
)

# Used when the subsystem is not reachable (dry run) or has not saved a value.
DEFAULT_SETTINGS = {
    "negative_stock_preorder_aware": "true",
    "phantom_outside_subsystem": "true",
    "phantom_ignore_before": "",
    "phantom_min_qty": "0",
    "receipt_over_tolerance": "0",
    "discrepancy_sum_check": "true",
    "discrepancy_bin_check": "false",
}


# ---- small helpers -------------------------------------------------------

def _date(value):
    try:
        return datetime.date.fromisoformat(str(value)[:10])
    except (TypeError, ValueError):
        return None


def _num(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _qty(value):
    """A quantity as it is written in a sentence: 3, not 3.0."""
    return "%g" % _num(value)


def _units(value):
    """"1 unit" / "2 units", so a sentence reads the way a person would say it."""
    return "%s %s" % (_qty(value), "unit" if abs(_num(value)) == 1 else "units")


def _setting(settings, key):
    value = (settings or {}).get(key)
    if value in (None, ""):
        value = DEFAULT_SETTINGS.get(key, "")
    return str(value)


def _flag(settings, key):
    return _setting(settings, key).strip().lower() == "true"


def _number(settings, key):
    try:
        return float(_setting(settings, key) or 0)
    except ValueError:
        return 0.0


def _since(today):
    return today - datetime.timedelta(days=cfg.get_int("SCAN_LOOKBACK_DAYS", 200))


# ---- one shared read cache per run ---------------------------------------
# Six checks ask for the same items, purchase orders and documents. Each is
# read once per run and kept on the client, so the API budget is spent once.

def _shared(zoho):
    cache = getattr(zoho, "_physical", None)
    if cache is None:
        cache = {"stock": None, "pos": None, "tos": None, "transit": None, "preorder": None, "wh": None, "bin_tracked": None,
                 "primary": None, "detail": {}, "spent": {}, "capped": set(), "flagged": []}
        setattr(zoho, "_physical", cache)
    return cache


def _capped(zoho, *names):
    hit = _shared(zoho)["capped"]
    return any(n in hit for n in names)


def _detail(zoho, path, doc_id, cap_name, *keys):
    """One cached detail read inside a per-family cap. None when the cap is hit."""
    if not doc_id:
        return None
    cache = _shared(zoho)
    key = "%s/%s" % (path, doc_id)
    if key in cache["detail"]:
        return cache["detail"][key]
    limit = cfg.get_int("MAX_DOC_DETAILS", 150)
    spent = cache["spent"].get(cap_name, 0)
    if spent >= limit:
        cache["capped"].add(cap_name)
        return None
    cache["spent"][cap_name] = spent + 1
    body = zoho.get("%s/%s" % (path, doc_id))
    out = {}
    for k in keys:
        if isinstance(body.get(k), dict):
            out = body[k]
            break
    cache["detail"][key] = out
    return out


def _warehouse_names(zoho):
    """{warehouse_id: name}; also remembers which warehouses track bins and
    which one Zoho Inventory Settings marks as the Primary Warehouse."""
    cache = _shared(zoho)
    if cache["wh"] is None:
        names = {}
        for path, key, ident, label in (("/locations", "locations", "location_id", "location_name"),
                                        ("/settings/warehouses", "warehouses", "warehouse_id", "warehouse_name")):
            try:
                rows = zoho.list_all(path, key)
            except RuntimeError:
                continue
            for w in rows:
                names[str(w.get(ident))] = w.get(label) or w.get("name") or str(w.get(ident))
            if names:
                cache["bin_tracked"] = [str(w.get(ident)) for w in rows
                                        if w.get("is_storage_location_enabled") in (True, "true")]
                primary = next((w for w in rows if w.get("is_primary") in (True, "true")
                               or w.get("is_org_level_primary") in (True, "true")), None)
                cache["primary"] = (str(primary.get(ident)), names.get(str(primary.get(ident)), "")) if primary else (None, None)
                break
        cache["wh"] = names
    return cache["wh"]


def _primary_warehouse(zoho):
    """(id, name) of the warehouse Zoho Inventory Settings marks Primary, or
    (None, None) if the field is absent (old orgs, or an unverified endpoint)."""
    _warehouse_names(zoho)  # populates cache["primary"] as a side effect
    return _shared(zoho).get("primary") or (None, None)


def _stock_rows(item):
    """The per-warehouse stock array of an item, whichever name Zoho uses."""
    for arr, qty_key, id_key, _label in LOC_KEYS:
        rows = item.get(arr)
        if rows:
            return [(str(r.get(id_key)), _num(r.get(qty_key, r.get("stock_on_hand")))) for r in rows]
    return []


def _bulk_item_details(zoho, items):
    """{item_id: item} from GET /itemdetails, which carries the per-warehouse
    stock array that the item list leaves out (confirmed on the test org, where
    /items answers without `locations`). 25 items per call. None when the org
    does not answer that endpoint at all, so the caller can fall back.
    """
    limit = cfg.get_int("MAX_ITEM_DETAILS", 3000)
    batch = max(1, cfg.get_int("ITEM_DETAIL_BATCH", 25))
    out = {}
    for start in range(0, min(len(items), limit), batch):
        chunk = items[start:start + batch]
        try:
            rows = zoho.get("/itemdetails", item_ids=",".join(str(i.get("item_id")) for i in chunk)).get("items", [])
        except RuntimeError:
            return out or None
        for row in rows:
            out[str(row.get("item_id"))] = row
    return out


def _stock_map(zoho):
    """({item_id: {sku, name, total, by_wh}}, every_item_covered).

    Where the item list carries the per-warehouse array, the whole scan is a
    handful of calls. Where it does not (the test org), the stock per warehouse
    comes from /itemdetails, 25 items at a time. If even that is refused, only
    items whose total is zero or below are read one by one — an item can still
    be negative in one warehouse while positive overall, so that scan is
    reported as incomplete and nothing is auto-resolved from it.
    """
    cache = _shared(zoho)
    if cache["stock"] is not None:
        return cache["stock"]
    try:
        items = zoho.list_all("/items", "items", filter_by="Status.Active")
    except RuntimeError:
        items = zoho.list_all("/items", "items")

    stock, missing, from_list = {}, [], False
    for it in items:
        item_id = str(it.get("item_id") or "")
        if not item_id:
            continue
        entry = {"sku": str(it.get("sku") or ""), "name": str(it.get("name") or ""),
                 "total": _num(it.get("stock_on_hand")), "by_wh": {}}
        rows = _stock_rows(it)
        if rows:
            from_list = True
            entry["by_wh"] = dict(rows)
        else:
            missing.append(it)
        stock[item_id] = entry

    complete = True
    if missing and not from_list:
        detailed = _bulk_item_details(zoho, missing)
        if detailed:
            for item_id, row in detailed.items():
                if item_id in stock:
                    stock[item_id]["by_wh"] = dict(_stock_rows(row))
            complete = len(detailed) >= len(missing)
        else:
            for it in [i for i in missing if _num(i.get("stock_on_hand")) <= 0][:cfg.get_int("MAX_SINGLE_ITEM_READS", 300)]:
                body = zoho.get("/items/%s" % it["item_id"])
                stock[str(it["item_id"])]["by_wh"] = dict(_stock_rows(body.get("item") or {}))
            complete = False  # items positive overall were never looked at per warehouse

    cache["stock"] = (stock, complete)
    return cache["stock"]


def _purchase_orders(zoho, today):
    cache = _shared(zoho)
    if cache["pos"] is None:
        cache["pos"] = zoho.list_all("/purchaseorders", "purchaseorders", date_start=_since(today).isoformat())
    return cache["pos"]


def _transfer_orders(zoho, today):
    cache = _shared(zoho)
    if cache["tos"] is None:
        cache["tos"] = zoho.list_all("/transferorders", "transfer_orders", date_start=_since(today).isoformat())
    return cache["tos"]


def _in_transit(zoho, today):
    """{item_id: quantity} sitting between two warehouses right now.

    Zoho counts a transfer that has left but not arrived in the item total and
    in no warehouse (confirmed on the test org: 27 in total, 25 in the
    warehouses, 2 on a transfer in transit). Without this the sum rule below
    would report every open transfer as a discrepancy.
    """
    cache = _shared(zoho)
    if cache["transit"] is not None:
        return cache["transit"]
    out = {}
    for to in _transfer_orders(zoho, today):
        if str(to.get("status", "")).lower() not in ("in_transit", "intransit"):
            continue
        lines = to.get("line_items")
        if not lines:
            detail = _detail(zoho, "/transferorders", to.get("transfer_order_id"), "transfer", "transfer_order")
            if detail is None:
                continue
            lines = detail.get("line_items") or []
        for line in lines:
            item_id = str(line.get("item_id") or "")
            if item_id:
                out[item_id] = out.get(item_id, 0) + _num(line.get("quantity_transfer", line.get("quantity")))
    cache["transit"] = out
    return out


def _preorder_incoming(zoho, settings, today):
    """Quantity per item still to arrive on open pre-order purchase orders.

    Only runs when PREORDER_PO_FIELD / PREORDER_PO_VALUE name the Zoho field
    that marks a pre-order (secrets.json). Without them nothing counts as a
    pre-order and every negative is reported — the fail-safe direction.
    """
    cache = _shared(zoho)
    if cache["preorder"] is not None:
        return cache["preorder"]
    out = {}
    if cfg.get("PREORDER_PO_FIELD") and cfg.get("PREORDER_PO_VALUE"):
        for po in _purchase_orders(zoho, today):
            status = str(po.get("status", "")).lower()
            if status in ("draft", "cancelled", "void", "received", "billed") or not _is_preorder(po):
                continue
            detail = _detail(zoho, "/purchaseorders", po.get("purchaseorder_id"), "po", "purchaseorder")
            if detail is None:
                continue
            for line in detail.get("line_items") or []:
                item_id = str(line.get("item_id") or "")
                left = _num(line.get("quantity")) - _num(line.get("quantity_received"))
                if item_id and left > 0:
                    out[item_id] = out.get(item_id, 0) + left
    cache["preorder"] = out
    return out


def _raise(zoho, finding):
    """Remembers the item/warehouse of each finding, for the bin check below."""
    _shared(zoho)["flagged"].append((finding.get("item_id", ""), str(finding.get("warehouse_id", "") or "")))
    return finding


# ---- 1. Negative Stock (pre-order aware) ---------------------------------
# Stock on Hand below zero in a warehouse. Stock cannot physically be below
# zero, so either something was received but never posted, or it was issued
# twice. Skipped when an open pre-order purchase order already covers the
# shortfall: selling ahead of a pre-order is how the business works, and
# PREORDER_OVERDUE watches those separately.

def check_negative_stock(zoho, settings, today):
    stock, complete = _stock_map(zoho)
    names = _warehouse_names(zoho)
    preorder = _preorder_incoming(zoho, settings, today) if _flag(settings, "negative_stock_preorder_aware") else {}
    findings = []
    for item_id, row in sorted(stock.items()):
        for wh_id, qty in sorted(row["by_wh"].items()):
            if qty >= 0:
                continue
            short = -qty
            incoming = preorder.get(item_id, 0)
            if incoming >= short:
                continue
            elsewhere = ", ".join("%s: %s" % (names.get(w, w), _qty(q))
                                  for w, q in sorted(row["by_wh"].items()) if w != wh_id)
            findings.append(_raise(zoho, {
                "finding_type": "NEGATIVE_STOCK",
                "sku": row["sku"], "item_id": item_id, "warehouse_id": wh_id,
                "evidence": {
                    "message": "Stock on Hand for %s (%s) in %s is %s. Stock cannot be below zero: either a receipt was never posted, or the item was issued twice." % (
                        row["sku"] or item_id, row["name"], names.get(wh_id, wh_id), _qty(qty)),
                    "stock_on_hand": _qty(qty),
                    "short_by": _qty(short),
                    "other_warehouses": elsewhere or "none",
                    "on_the_way_from_pre_orders": _qty(incoming),
                    "rule": "Negative Stock (pre-order aware)",
                },
            }))
    return findings, (["NEGATIVE_STOCK"] if complete else [])


# ---- 2. Transfer From Negative Source ------------------------------------
# A transfer in the lookback window whose source warehouse is now negative for
# the item it moved: stock was sent out of a warehouse that did not have it, so
# the shortage was pushed somewhere else instead of being explained.

def check_transfer_from_negative_source(zoho, settings, today):
    stock, complete = _stock_map(zoho)
    names = _warehouse_names(zoho)
    findings = []
    for to in _transfer_orders(zoho, today):
        if str(to.get("status", "")).lower() in ("draft", "cancelled", "void"):
            continue
        source = str(to.get("from_location_id") or to.get("from_warehouse_id") or "")
        lines = to.get("line_items")
        if not lines or not source:
            detail = _detail(zoho, "/transferorders", to.get("transfer_order_id"), "transfer", "transfer_order")
            if detail is None:
                continue
            lines = detail.get("line_items") or []
            source = str(detail.get("from_location_id") or detail.get("from_warehouse_id") or source)
        number = to.get("transfer_order_number") or to.get("transfer_order_id")
        destination = str(to.get("to_location_id") or to.get("to_warehouse_id") or "")
        for line in lines or []:
            item_id = str(line.get("item_id") or "")
            held = stock.get(item_id, {}).get("by_wh", {}).get(source)
            if held is None or held >= 0:
                continue
            moved = _qty(line.get("quantity_transfer", line.get("quantity")))
            findings.append(_raise(zoho, {
                "finding_type": "TRANSFER_FROM_NEGATIVE_SOURCE",
                "sku": stock.get(item_id, {}).get("sku", "") or str(line.get("sku") or ""),
                "item_id": item_id, "warehouse_id": source,
                "reference_type": "TO", "reference_id": to.get("transfer_order_id"), "reference_no": number,
                "dedup_key": "TRANSFER_FROM_NEGATIVE_SOURCE|TO|%s|%s" % (to.get("transfer_order_id"), item_id),
                "evidence": {
                    "message": "Transfer %s dated %s moved %s of %s out of %s, which now holds %s. The source warehouse did not have the stock it sent." % (
                        number, to.get("date"), moved, stock.get(item_id, {}).get("sku", "") or item_id,
                        names.get(source, source), _qty(held)),
                    "transferred": moved,
                    "source_stock_now": _qty(held),
                    "destination": names.get(destination, destination or "—"),
                    "rule": "Transfer From Negative Source",
                },
            }))
    covered = ["TRANSFER_FROM_NEGATIVE_SOURCE"] if complete and not _capped(zoho, "transfer") else []
    return findings, covered


# ---- 3. Phantom Adjustment -----------------------------------------------
# A posted Zoho adjustment that nothing in this subsystem asked for (its
# reference is not an IA-... number), or one posted with no reason at all.
# Stock changed and no approved request stands behind it, so the SKU is locked
# until somebody explains it. `phantom_ignore_before` (Settings) holds the
# go-live date, so adjustments from before the subsystem existed stay quiet.

def check_phantom_adjustments(zoho, settings, today):
    ignore_before = _date(_setting(settings, "phantom_ignore_before"))
    flag_outside = _flag(settings, "phantom_outside_subsystem")
    min_qty = _number(settings, "phantom_min_qty")
    names = _warehouse_names(zoho)
    findings = []
    for adj in zoho.list_all("/inventoryadjustments", "inventory_adjustments", date_start=_since(today).isoformat()):
        if str(adj.get("status", "")).lower() in ("draft", "void", "cancelled"):
            continue  # drafts are the UNPOSTED_ADJUSTMENT check
        when = _date(adj.get("date"))
        if ignore_before and when and when < ignore_before:
            continue
        reference = str(adj.get("reference_number") or "").strip()
        reason = str(adj.get("reason") or "").strip()
        outside = flag_outside and not IA_NUMBER.match(reference)
        if not outside and reason:
            continue
        why = []
        if outside:
            why.append("it was posted straight into Zoho, not through this subsystem (reference: %s)" % (reference or "empty"))
        if not reason:
            why.append("it carries no reason")
        adj_id = adj.get("inventory_adjustment_id")
        detail = _detail(zoho, "/inventoryadjustments", adj_id, "adjustment", "inventory_adjustment")
        if detail is None:
            continue
        header_wh = str(detail.get("location_id") or detail.get("warehouse_id") or "")
        for line in detail.get("line_items") or []:
            quantity = _num(line.get("quantity_adjusted", line.get("quantity")))
            if min_qty and abs(quantity) < min_qty:
                continue
            item_id = str(line.get("item_id") or "")
            warehouse = str(line.get("location_id") or line.get("warehouse_id") or header_wh)
            findings.append(_raise(zoho, {
                "finding_type": "PHANTOM_ADJUSTMENT",
                "sku": str(line.get("sku") or ""), "item_id": item_id, "warehouse_id": warehouse,
                "reference_type": "IA", "reference_id": adj_id,
                "reference_no": reference or detail.get("inventory_adjustment_number") or str(adj_id),
                "dedup_key": "PHANTOM_ADJUSTMENT|IA|%s|%s" % (adj_id, item_id),
                "evidence": {
                    "message": "Adjustment %s dated %s changed %s in %s by %s, and %s." % (
                        reference or adj_id, adj.get("date"),
                        line.get("sku") or line.get("name") or item_id,
                        names.get(warehouse, warehouse) if warehouse else "the org",
                        _qty(quantity), " and ".join(why)),
                    "quantity_adjusted": _qty(quantity),
                    "reason_in_zoho": reason or "(none)",
                    "reference_in_zoho": reference or "(none)",
                    "posted_by": detail.get("created_by_name") or detail.get("last_modified_by_name") or "",
                    "rule": "Phantom Adjustment",
                },
            }))
    return findings, ([] if _capped(zoho, "adjustment") else ["PHANTOM_ADJUSTMENT"])


# ---- 4 and 5. Purchase receipts ------------------------------------------
# One pass over the received purchase orders answers both:
#   Duplicate / Early Receipt     more received on a line than was ordered
#                                 (over `receipt_over_tolerance`), or a receipt
#                                 dated before the purchase order itself.
#   Receiving Warehouse mismatch  a receipt line booked into a warehouse other
#                                 than the one the purchase order line names.

def check_purchase_receipts(zoho, settings, today):
    tolerance = _number(settings, "receipt_over_tolerance")
    names = _warehouse_names(zoho)
    findings = []
    for po in _purchase_orders(zoho, today):
        status = str(po.get("status", "")).lower()
        received_status = str(po.get("received_status", "")).lower()
        if status in ("draft", "cancelled", "void"):
            continue
        if status not in ("partially_received", "received", "billed") and received_status not in ("received", "partially_received"):
            continue
        po_id = po.get("purchaseorder_id")
        detail = _detail(zoho, "/purchaseorders", po_id, "po", "purchaseorder")
        if detail is None:
            continue
        number = detail.get("purchaseorder_number") or po.get("purchaseorder_number") or str(po_id)
        ordered_on = _date(detail.get("date"))
        receives = detail.get("purchasereceives") or []
        header_wh = str(detail.get("location_id") or detail.get("warehouse_id") or "")
        lines = detail.get("line_items") or []

        # Over-receipt: the warehouse was credited with more than was ordered.
        for line in lines:
            ordered = _num(line.get("quantity"))
            received = _num(line.get("quantity_received"))
            if ordered <= 0 or received - ordered <= tolerance:
                continue
            item_id = str(line.get("item_id") or "")
            warehouse = str(line.get("location_id") or line.get("warehouse_id") or header_wh)
            findings.append(_raise(zoho, {
                "finding_type": "DUPLICATE_EARLY_RECEIPT",
                "sku": str(line.get("sku") or ""), "item_id": item_id, "warehouse_id": warehouse,
                "reference_type": "PO", "reference_id": po_id, "reference_no": number,
                "dedup_key": "DUPLICATE_EARLY_RECEIPT|PO|%s|%s" % (po_id, item_id),
                "evidence": {
                    "message": "%s ordered %s of %s but %s were received over %d %s. The extra %s %s in stock with no purchase behind it — most often the same delivery received twice." % (
                        number, _qty(ordered), line.get("sku") or item_id, _qty(received), len(receives),
                        "receipt" if len(receives) == 1 else "receipts", _units(received - ordered),
                        "is" if abs(received - ordered) == 1 else "are"),
                    "ordered": _qty(ordered), "received": _qty(received), "over_by": _qty(received - ordered),
                    "receipts": len(receives), "vendor": detail.get("vendor_name", ""),
                    "rule": "Duplicate Early-Receipt (over-receipt)",
                },
            }))

        # Early receipt: stock booked in before the order existed. The finding
        # locks the SKU (Section 10.5), so it has to name one — and only the
        # items this receipt actually brought in. The order may carry ten other
        # lines that did not arrive early, and locking those would freeze stock
        # nobody is questioning.
        for receive in receives:
            received_on = _date(receive.get("date"))
            if not (ordered_on and received_on and received_on < ordered_on):
                continue
            arrived = _detail(zoho, "/purchasereceives", receive.get("receive_id"), "receive",
                              "purchasereceive", "purchase_receive", "purchasereceives")
            for line in (arrived or {}).get("line_items") or []:
                item_id = str(line.get("item_id") or "")
                if not item_id:
                    continue  # a finding naming no item would lock nothing and show an empty row
                ordered_line = next((l for l in lines if str(l.get("item_id") or "") == item_id), {})
                warehouse = str(line.get("location_id") or line.get("warehouse_id")
                                or ordered_line.get("location_id") or ordered_line.get("warehouse_id") or header_wh)
                findings.append(_raise(zoho, {
                    "finding_type": "DUPLICATE_EARLY_RECEIPT",
                    "sku": str(line.get("sku") or ordered_line.get("sku") or ""),
                    "item_id": item_id, "warehouse_id": warehouse,
                    "reference_type": "PO", "reference_id": po_id, "reference_no": number,
                    "dedup_key": "DUPLICATE_EARLY_RECEIPT|RECEIVE|%s|%s" % (receive.get("receive_id"), item_id),
                    "evidence": {
                        "message": "Receipt %s on %s is dated before purchase order %s itself (%s). The stock was booked in before it was ordered." % (
                            receive.get("receive_number") or receive.get("receive_id"), received_on.isoformat(),
                            number, ordered_on.isoformat()),
                        "received_on": received_on.isoformat(), "ordered_on": ordered_on.isoformat(),
                        "quantity": _qty(line.get("quantity", line.get("quantity_received"))),
                        "vendor": detail.get("vendor_name", ""),
                        "rule": "Duplicate Early-Receipt (early)",
                    },
                }))

        # Receiving warehouse mismatch: where the purchase order said it should land.
        wanted = {}
        for line in lines:
            item_id = str(line.get("item_id") or "")
            warehouse = str(line.get("location_id") or line.get("warehouse_id") or header_wh)
            wanted.setdefault(item_id, []).append(warehouse)
        for receive in receives:
            got = _detail(zoho, "/purchasereceives", receive.get("receive_id"), "receive",
                          "purchasereceive", "purchase_receive", "purchasereceives")
            if got is None:
                break
            receive_wh = str(got.get("location_id") or got.get("warehouse_id") or "")
            for line in got.get("line_items") or []:
                item_id = str(line.get("item_id") or "")
                into = str(line.get("location_id") or line.get("warehouse_id") or receive_wh)
                asked_for = [w for w in wanted.get(item_id, []) if w]
                if not into or not asked_for or into in asked_for:
                    continue  # one of the order's lines did ask for this warehouse
                expected = asked_for[0]
                quantity = _qty(line.get("quantity", line.get("quantity_received")))
                findings.append(_raise(zoho, {
                    "finding_type": "RECEIVING_WAREHOUSE_MISMATCH",
                    "sku": str(line.get("sku") or ""), "item_id": item_id, "warehouse_id": into,
                    "reference_type": "PO", "reference_id": po_id, "reference_no": number,
                    "dedup_key": "RECEIVING_WAREHOUSE_MISMATCH|%s|%s" % (receive.get("receive_id"), item_id),
                    "evidence": {
                        "message": "%s asked for %s of %s to go to %s, but receipt %s booked it into %s. The stock is in the wrong warehouse." % (
                            number, quantity, line.get("sku") or item_id, names.get(expected, expected),
                            receive.get("receive_number") or receive.get("receive_id"), names.get(into, into)),
                        "ordered_for": names.get(expected, expected),
                        "received_into": names.get(into, into),
                        "ordered_for_id": expected,
                        "received_into_id": into,
                        "quantity": quantity,
                        "rule": "Receiving Warehouse mismatch",
                    },
                }))
    # Both types read the receipts themselves, so a cap on either leaves them out.
    covered = [] if _capped(zoho, "po", "receive") else ["DUPLICATE_EARLY_RECEIPT", "RECEIVING_WAREHOUSE_MISMATCH"]
    return findings, covered


# ---- 6. Wrong-Warehouse Sales Order --------------------------------------
# A sales order still to be shipped, raised against a warehouse that does not
# hold enough of the item while another warehouse does. Shipping it from there
# would drive that warehouse negative; the fix is a transfer, not an
# adjustment, so Section 10.5 routes it as "Corrective TO".

def check_wrong_warehouse_so(zoho, settings, today):
    stock, complete = _stock_map(zoho)
    names = _warehouse_names(zoho)
    findings = []
    for so in zoho.list_all("/salesorders", "salesorders", date_start=_since(today).isoformat()):
        if str(so.get("status", "")).lower() in ("draft", "cancelled", "void", "closed", "completed"):
            continue
        if str(so.get("shipped_status", "")).lower() in ("shipped", "fulfilled"):
            continue  # already gone; nothing left to re-route
        so_id = so.get("salesorder_id")
        detail = _detail(zoho, "/salesorders", so_id, "so", "salesorder")
        if detail is None:
            continue
        number = detail.get("salesorder_number") or so.get("salesorder_number") or str(so_id)
        header_wh = str(detail.get("location_id") or detail.get("warehouse_id") or "")
        for line in detail.get("line_items") or []:
            item_id = str(line.get("item_id") or "")
            warehouse = str(line.get("location_id") or line.get("warehouse_id") or header_wh)
            ordered = _num(line.get("quantity")) - _num(line.get("quantity_shipped"))
            row = stock.get(item_id)
            if not warehouse or not row or not row["by_wh"] or ordered <= 0:
                continue
            here = row["by_wh"].get(warehouse, 0)
            if here >= ordered:
                continue
            elsewhere = [(w, q) for w, q in sorted(row["by_wh"].items()) if w != warehouse and q >= ordered]
            if not elsewhere:
                continue  # nobody has it: a stock problem, not the wrong warehouse
            findings.append(_raise(zoho, {
                "finding_type": "WRONG_WAREHOUSE_SO",
                "sku": row["sku"] or str(line.get("sku") or ""), "item_id": item_id, "warehouse_id": warehouse,
                "reference_type": "SO", "reference_id": so_id, "reference_no": number,
                "dedup_key": "WRONG_WAREHOUSE_SO|SO|%s|%s" % (so_id, item_id),
                "evidence": {
                    "message": "Sales order %s (%s) takes %s of %s from %s, which holds %s, while %s has enough. Shipping it from %s would drive that warehouse negative." % (
                        number, detail.get("customer_name", ""), _qty(ordered), row["sku"] or item_id,
                        names.get(warehouse, warehouse), _qty(here),
                        names.get(elsewhere[0][0], elsewhere[0][0]), names.get(warehouse, warehouse)),
                    "still_to_ship": _qty(ordered),
                    "stock_here": _qty(here),
                    "warehouses_with_enough": ", ".join("%s: %s" % (names.get(w, w), _qty(q)) for w, q in elsewhere),
                    "rule": "Wrong-Warehouse Sales Order",
                },
            }))
    covered = ["WRONG_WAREHOUSE_SO"] if complete and not _capped(zoho, "so") else []
    return findings, covered


# ---- 6b. Sales order not on the Primary Warehouse -------------------------
# Every open Sales Order is expected to route through the org's Primary
# Warehouse (Zoho Inventory Settings -> Warehouses -> the one flagged
# Primary). One assigned elsewhere is reviewed, not auto-corrected: it may be
# a deliberate pick from where the stock actually sits, or a mistake that
# should have gone through the primary warehouse instead — so the finding
# carries stock at both warehouses for the Resolver to judge. Silently does
# nothing if no warehouse is marked Primary in Zoho (old orgs, or an
# unverified endpoint) rather than guessing one.

def check_so_not_primary_warehouse(zoho, settings, today):
    primary_id, primary_name = _primary_warehouse(zoho)
    if not primary_id:
        return [], []
    stock, complete = _stock_map(zoho)
    names = _warehouse_names(zoho)
    findings = []
    for so in zoho.list_all("/salesorders", "salesorders", date_start=_since(today).isoformat()):
        if str(so.get("status", "")).lower() in ("draft", "cancelled", "void", "closed", "completed"):
            continue
        if str(so.get("shipped_status", "")).lower() in ("shipped", "fulfilled"):
            continue
        so_id = so.get("salesorder_id")
        detail = _detail(zoho, "/salesorders", so_id, "so", "salesorder")
        if detail is None:
            continue
        number = detail.get("salesorder_number") or so.get("salesorder_number") or str(so_id)
        header_wh = str(detail.get("location_id") or detail.get("warehouse_id") or "")
        for line in detail.get("line_items") or []:
            warehouse = str(line.get("location_id") or line.get("warehouse_id") or header_wh)
            if not warehouse or warehouse == primary_id:
                continue
            item_id = str(line.get("item_id") or "")
            row = stock.get(item_id)
            if not row or not row.get("by_wh"):
                continue  # a service/non-inventory line (e.g. "Delivery", "Pick Up") -- never warehouse-tracked
            here = row["by_wh"].get(warehouse, 0)
            at_primary = row["by_wh"].get(primary_id, 0)
            findings.append(_raise(zoho, {
                "finding_type": "SO_NOT_PRIMARY_WAREHOUSE",
                "sku": row.get("sku") or str(line.get("sku") or ""), "item_id": item_id, "warehouse_id": warehouse,
                "reference_type": "SO", "reference_id": so_id, "reference_no": number,
                "dedup_key": "SO_NOT_PRIMARY_WAREHOUSE|SO|%s|%s" % (so_id, item_id),
                "evidence": {
                    "message": "Sales order %s (%s) is set to %s, not the Primary Warehouse (%s). %s holds %s of %s here; %s holds %s. Confirm whether this should route through %s instead." % (
                        number, detail.get("customer_name", ""), names.get(warehouse, warehouse), primary_name,
                        names.get(warehouse, warehouse), _qty(here), row.get("sku") or item_id,
                        primary_name, _qty(at_primary), primary_name),
                    "warehouse_here": _qty(here), "warehouse_at_primary": _qty(at_primary),
                    "primary_warehouse_id": primary_id,
                    "rule": "Sales Order not on Primary Warehouse",
                },
            }))
    covered = ["SO_NOT_PRIMARY_WAREHOUSE"] if complete and not _capped(zoho, "so") else []
    return findings, covered


# ---- 7. Unexplained discrepancy ------------------------------------------
# Zoho's own numbers do not add up, so no document explains the difference:
#   sum rule  an item's total Stock on Hand is not the sum of its warehouses.
#   bin rule  a warehouse total is not the sum of the bins holding the item.
#             The bins are where the stock physically sits, so their total is
#             sent as the counted quantity and the finding page opens with the
#             corrective adjustment for the difference already filled in.
# The bin rule needs the wider Zoho scope (GET /storagelocations) and stays off
# until an Admin turns it on in Settings.

def check_unexplained_discrepancy(zoho, settings, today):
    stock, complete = _stock_map(zoho)
    names = _warehouse_names(zoho)
    cache = _shared(zoho)
    sum_on, bin_on = _flag(settings, "discrepancy_sum_check"), _flag(settings, "discrepancy_bin_check")
    findings, covered_sum, covered_bins = [], False, False

    if sum_on:
        transit = _in_transit(zoho, today)
        covered_sum = complete and not _capped(zoho, "transfer")
        for item_id, row in sorted(stock.items()):
            if not row["by_wh"]:
                continue
            summed = sum(row["by_wh"].values())
            moving = transit.get(item_id, 0)
            gap = row["total"] - summed - moving
            if abs(gap) < 0.0001:
                continue
            findings.append(_raise(zoho, {
                "finding_type": "UNEXPLAINED_DISCREPANCY",
                "sku": row["sku"], "item_id": item_id, "warehouse_id": "",
                "dedup_key": "UNEXPLAINED_DISCREPANCY|SUM|%s" % item_id,
                "evidence": {
                    "message": "Zoho reports %s in total for %s (%s) but the warehouses add up to %s and %s. The difference of %s is in no warehouse and on no transfer." % (
                        _qty(row["total"]), row["sku"] or item_id, row["name"], _qty(summed),
                        ("nothing is in transit" if not moving else "%s %s in transit"
                         % (_units(moving), "is" if abs(moving) == 1 else "are")), _units(gap)),
                    "total_in_zoho": _qty(row["total"]), "warehouses_add_up_to": _qty(summed),
                    "in_transit_on_transfers": _qty(moving),
                    "difference": _qty(gap),
                    "per_warehouse": ", ".join("%s: %s" % (names.get(w, w), _qty(q))
                                               for w, q in sorted(row["by_wh"].items())),
                    "rule": "Unexplained discrepancy (warehouses do not add up to the total)",
                },
            }))

    if bin_on:
        limit = cfg.get_int("MAX_BIN_CHECKS", 100)
        tracked = cache.get("bin_tracked") or list(names)
        # What this run already flagged first, then everything else holding stock.
        rest = [(i, w) for i, r in sorted(stock.items()) for w, q in sorted(r["by_wh"].items()) if q]
        pairs, seen = [], set()
        for item_id, wh_id in cache["flagged"] + rest:
            if not item_id or not wh_id or wh_id not in tracked or (item_id, wh_id) in seen:
                continue
            seen.add((item_id, wh_id))
            pairs.append((item_id, wh_id))
        covered_bins = len(pairs) <= limit
        for item_id, wh_id in pairs[:limit]:
            try:
                bins = zoho.get("/storagelocations", location_id=wh_id, item_id=item_id).get("storage_locations", [])
            except RuntimeError:
                covered_bins = False  # the narrow scope cannot read bins
                break
            mine = [b for b in bins if str(b.get("location_id")) == str(wh_id)]
            if not mine:
                continue  # no bin holds it: nothing to compare, not a discrepancy
            held = sum(_num(b.get("balance_quantity")) for b in mine)
            row = stock.get(item_id) or {"sku": "", "name": "", "by_wh": {}}
            in_zoho = row["by_wh"].get(wh_id, 0)
            if abs(held - in_zoho) < 0.0001:
                continue
            findings.append({
                "finding_type": "UNEXPLAINED_DISCREPANCY",
                "sku": row["sku"], "item_id": item_id, "warehouse_id": wh_id,
                "dedup_key": "UNEXPLAINED_DISCREPANCY|BIN|%s|%s" % (item_id, wh_id),
                "evidence": {
                    "message": "%s shows %s of %s (%s) in stock, but its bins hold %s. The bins are where the stock actually sits." % (
                        names.get(wh_id, wh_id), _qty(in_zoho), row["sku"] or item_id, row["name"], _qty(held)),
                    # The finding page compares this with Zoho and pre-fills the correction.
                    "counted": int(held) if float(held).is_integer() else held,
                    "stock_on_hand": _qty(in_zoho),
                    "bins": ", ".join("%s: %s" % (b.get("name"), _qty(b.get("balance_quantity"))) for b in mine),
                    "rule": "Unexplained discrepancy (bins do not add up to the warehouse total)",
                },
            })

    ok = (sum_on or bin_on) and (covered_sum or not sum_on) and (covered_bins or not bin_on)
    return findings, (["UNEXPLAINED_DISCREPANCY"] if ok else [])


PHYSICAL_CHECKS = [
    check_negative_stock,
    check_transfer_from_negative_source,
    check_phantom_adjustments,
    check_purchase_receipts,
    check_wrong_warehouse_so,
    check_so_not_primary_warehouse,
    check_unexplained_discrepancy,
]


def run_physical_checks(zoho, settings, today):
    """All six in one call. main.py runs them one by one, so one failing check
    cannot hide the rest; this stays for anything calling the module directly.
    """
    findings, covered = [], []
    for check in PHYSICAL_CHECKS:
        found, types = check(zoho, settings, today)
        findings.extend(found)
        covered.extend(types)
    return findings, covered
