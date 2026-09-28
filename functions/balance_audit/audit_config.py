"""Configuration: Catalyst environment variables first, then secrets.json."""
import json
import os

_HERE = os.path.dirname(os.path.abspath(__file__))
_secrets = {}
try:
    with open(os.path.join(_HERE, "secrets.json"), "r", encoding="utf-8") as fh:
        _secrets = json.load(fh)
except FileNotFoundError:
    pass


def get(name, default=""):
    value = os.environ.get(name)
    if value not in (None, ""):
        return value
    value = _secrets.get(name)
    if value not in (None, ""):
        return value
    return default


def get_int(name, default):
    try:
        return int(float(get(name, str(default))))
    except ValueError:
        return default


def get_float(name, default):
    try:
        return float(get(name, str(default)))
    except ValueError:
        return default
