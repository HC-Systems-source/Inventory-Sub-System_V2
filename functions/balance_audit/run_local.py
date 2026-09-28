"""Run Balance Audit on your own PC against the TEST org, without sending.

    cd functions/balance_audit
    python run_local.py            # dry run: prints findings only
    python run_local.py --send     # also sends them into the subsystem
"""
import json
import logging
import sys

from main import run_audit

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")

if __name__ == "__main__":
    result = run_audit(send="--send" in sys.argv)
    print(json.dumps(result, indent=2, default=str))
