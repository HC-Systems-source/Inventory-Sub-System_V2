"""Balance Audit — Catalyst Job Function (Python).

Scheduled nightly (proposed, open item 15) from Catalyst Job Scheduling.
Reads Zoho Inventory (never writes), runs every check, and sends each result
into the Inventory Subsystem as a finding. The subsystem handles dedup,
reopen and auto-resolve (architecture Sections 10.7, 10.8).
"""
import datetime
import logging
import traceback

from completeness_checks import CHECKS
from physical_checks import run_physical_checks
from routing import finalize
from subsystem_client import SubsystemClient
from zoho_client import BudgetExceeded, ZohoReadClient

log = logging.getLogger("balance_audit")
MANILA = datetime.timezone(datetime.timedelta(hours=8))


def run_audit(send=True):
    now = datetime.datetime.now(MANILA)
    today = now.date()
    run_id = "BA-" + now.strftime("%Y%m%d-%H%M%S")
    started = now.strftime("%Y-%m-%d %H:%M:%S")

    subsystem = SubsystemClient() if send else None
    settings = subsystem.config() if send else {}
    zoho = ZohoReadClient()
    if send:
        subsystem.start_run(run_id, started)

    raw, covered, problems = [], [], []
    all_checks = list(CHECKS) + [run_physical_checks]
    for check in all_checks:
        name = getattr(check, "__name__", str(check))
        try:
            found, types = check(zoho, settings, today)
            raw.extend(found)
            covered.extend(types)
            log.info("%s: %d finding(s)", name, len(found))
        except BudgetExceeded as exc:
            problems.append("%s stopped: %s" % (name, exc))
            break
        except Exception as exc:  # one failing check must not hide the others
            problems.append("%s failed: %s" % (name, exc))
            log.error(traceback.format_exc())

    detected = datetime.datetime.now(MANILA).strftime("%Y-%m-%d %H:%M:%S")
    findings = [finalize(r, run_id, detected) for r in raw]
    status = "SUCCESS" if not problems else "PARTIAL"
    notes = "Zoho API calls: %d. %s" % (zoho.calls, " | ".join(problems))

    if not send:
        return {"run_id": run_id, "findings": findings, "covered": covered, "status": status, "notes": notes}

    totals = subsystem.send_findings(run_id, findings)
    # A PARTIAL run still sends what it found, but only types whose scan
    # completed are listed as covered, so nothing is auto-resolved by mistake.
    result = subsystem.finish_run(run_id, covered, status, notes)
    return {"run_id": run_id, "sent": len(findings), "totals": totals, "finish": result, "status": status, "notes": notes}


def handler(job_request, context):
    """Catalyst Job Function entry point."""
    try:
        result = run_audit(send=True)
        log.info("Balance Audit finished: %s", result)
        context.close_with_success()
    except Exception:
        log.error(traceback.format_exc())
        context.close_with_failure()
