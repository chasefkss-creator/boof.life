"""Admin Overview actions called after website admin authentication."""

import ipaddress
import json
import re
import shutil
import socket
import sqlite3
import subprocess
import time
from contextlib import closing
from datetime import datetime, timezone
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

import boof_access as access

ACCESS_ACTIONS = {"ops-revoke-browsers", "ops-cancel-codes"}
ACTIONS = {"ops-overview", "ops-check"} | ACCESS_ACTIONS

SERVICES = {
    "frankly-chat.service": "Frankly chat",
    "frankly-chat-matrix.service": "Frankly Matrix server",
    "frankly-download.service": "Frankly downloads",
    "game-harbor.service": "Game Harbor community",
    "game-harbor-public.service": "Game Harbor public",
    "game-harbor-minecraft.service": "Game Harbor Minecraft",
    "boofbox-friends.service": "BoofBox friends",
    "tailscaled.service": "Tailscale",
    "household-status.service": "Household status",
    "caddy.service": "Caddy web server",
}
BACKUP_TIMER = "household-snapshot.timer"
LINKS_PATH = "/etc/boof-operations-links.json"

VPS = "155.138.135.102"
FUNNEL = "https://house.polecat-arctic.ts.net"
ORIGIN = "https://boof.life"
TIMEOUT = 4

UNIT_WORD = re.compile(r"[a-z][a-z-]{0,31}")
TIMESTAMP = re.compile(r"(?:[A-Za-z]{3} )?(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)(?:\.\d+)? UTC")
NETLOC = re.compile(r"[a-z0-9.-]+(?::[0-9]{1,5})?")


def units():
    """Return properties of the fixed units, or nothing if systemd cannot answer."""
    command = [
        "/usr/bin/systemctl", "show", "--no-pager",
        "--property=Id,LoadState,ActiveState,SubState,LastTriggerUSec",
        *SERVICES, BACKUP_TIMER,
    ]
    try:
        result = subprocess.run(
            command, capture_output=True, text=True, timeout=TIMEOUT, check=True,
            env={"LC_ALL": "C", "TZ": "UTC"},
        )
    except (OSError, subprocess.SubprocessError, UnicodeError):
        return {}
    found = {}
    for block in result.stdout.split("\n\n"):
        values = dict(line.split("=", 1) for line in block.splitlines() if "=" in line)
        if "Id" in values:
            found[values["Id"]] = values
    return found


def unit_state(values):
    state = values.get("ActiveState", "")
    if values.get("LoadState") != "loaded" or not UNIT_WORD.fullmatch(state):
        return "unknown"
    return state


def service(unit, values):
    item = {"id": unit, "label": SERVICES[unit], "state": unit_state(values)}
    if values.get("LoadState") == "not-found":
        item["detail"] = "Not installed"
    elif item["state"] != "unknown" and UNIT_WORD.fullmatch(values.get("SubState", "")):
        item["detail"] = values["SubState"]
    return item


def timestamp(value):
    """Convert systemctl's UTC timestamp to epoch seconds; None if never or unreadable."""
    match = TIMESTAMP.fullmatch(value or "")
    if not match:
        return None
    try:
        parsed = datetime.strptime(match[1], "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None
    return int(parsed.replace(tzinfo=timezone.utc).timestamp())


def backups(values):
    # The timer only says when a run was started, never whether it succeeded.
    state = unit_state(values)
    if state == "unknown":
        return {"state": "unknown", "lastRun": None}
    return {
        "state": "scheduled" if state == "active" else "not-scheduled",
        "lastRun": timestamp(values.get("LastTriggerUSec")),
    }


def read(path):
    with open(path, encoding="ascii") as source:
        return source.read(16384)


def uptime():
    return int(float(read("/proc/uptime").split()[0]))


def load():
    values = [float(value) for value in read("/proc/loadavg").split()[:3]]
    if len(values) != 3:
        raise ValueError("Incomplete load average")
    return values


def memory():
    values = dict(line.split(":", 1) for line in read("/proc/meminfo").splitlines())
    total, available = (int(values[key].split()[0]) * 1024 for key in ("MemTotal", "MemAvailable"))
    return {"used": total - available, "total": total}


def disk():
    usage = shutil.disk_usage("/")
    return {"used": usage.used, "total": usage.total}


def measure(reader):
    try:
        return reader()
    except (OSError, ValueError, KeyError, IndexError):
        return None


def private_link(key, value):
    """Accept only a bare tailnet address with the scheme expected for this key."""
    if not isinstance(value, str):
        return False
    try:
        parts = urlsplit(value)
        parts.port  # Raises for an out-of-range port.
        if not NETLOC.fullmatch(parts.netloc) or value != f"{parts.scheme}://{parts.netloc}/":
            return False
        if key == "jarvis":
            return (parts.scheme == "http"
                    and ipaddress.ip_address(parts.hostname) in ipaddress.ip_network("100.64.0.0/10"))
        return key == "household" and parts.scheme == "https" and parts.hostname.endswith(".ts.net")
    except ValueError:
        return False


def links():
    # Private addresses live only in this root-managed file, never in public source.
    try:
        with open(LINKS_PATH, "rb") as source:
            config = json.loads(source.read(4096))
    except (OSError, ValueError, RecursionError):
        return {}
    if not isinstance(config, dict):
        return {}
    return {key: config[key] for key in ("jarvis", "household") if private_link(key, config.get(key))}


def overview():
    found = units()
    return {
        "sampledAt": int(time.time()),
        "vps": {
            "uptimeSeconds": measure(uptime),
            "load": measure(load),
            "memory": measure(memory),
            "disk": measure(disk),
        },
        "services": [service(unit, found.get(unit, {})) for unit in SERVICES],
        "backups": backups(found.get(BACKUP_TIMER, {})),
        "links": links(),
    }


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def http(url, *, code=200, text=b"", header=None, post=False, origin=ORIGIN):
    headers = {"Origin": origin} if origin else {}
    request = Request(url, data=b"" if post else None, headers=headers)
    try:
        response = build_opener(NoRedirect).open(request, timeout=TIMEOUT)
    except HTTPError as error:
        response = error
    with response:
        return (response.code == code
                and (header is None or response.headers.get(header[0]) == header[1])
                and (not text or text in response.read(65536)))


def listener(port):
    with socket.create_connection((VPS, port), timeout=TIMEOUT):
        return True


# id: (probe, message when it passes, message when it does not)
CHECKS = {
    "website": (
        lambda: http(ORIGIN + "/", text=b"Game Harbor"),
        "The home page loaded with its expected content.",
        "The home page did not load with its expected content.",
    ),
    "harbor-public": (
        lambda: listener(18880),
        "The TCP listener accepted a connection. Gameplay was not tested.",
        "The TCP listener did not accept a connection.",
    ),
    "frankly-chat": (
        # This route rejects any request that carries an Origin header.
        lambda: http("https://chat.boof.life:8443/app-shelf/family/health",
                     text=b'"Frankly"', origin=None),
        "The chat gateway was reached. Sign-in and message delivery were not tested.",
        "The chat gateway check did not get its expected answer.",
    ),
    "frankly-downloads": (
        lambda: http("https://downloads.boof.life:8443/frankly-apk",
                     code=400, text=b"Download unavailable", post=True),
        "The download page rejected an empty request as expected. No download was tested.",
        "The download page did not give its expected rejection.",
    ),
    "boofbox": (
        lambda: http(FUNNEL + "/boofbox/health-check", code=404, header=("X-Boof", "1"), post=True),
        "BoofBox answered its health marker. Pairing and streaming were not tested.",
        "BoofBox did not answer with its health marker.",
    ),
    "tailscale": (
        lambda: http(FUNNEL + "/boof-life-monitor", code=404, text=b"404 page not found", post=True),
        "Tailscale Funnel answered. The apps behind it were not tested.",
        "Tailscale Funnel did not give its expected answer.",
    ),
}


def check(check_id):
    probe, passed, failed = CHECKS[check_id]
    try:
        ok = probe()
    except (OSError, HTTPException, ValueError):
        ok = False
    return {"id": check_id, "ok": ok, "message": passed if ok else failed}


def access_counts(db, current, now):
    def count(query, *values):
        return db.execute("SELECT count(*) FROM " + query, values).fetchone()[0]

    return {
        "browsers": count("panel WHERE kind='browser' AND expiry>?", now),
        "otherSessions": count("panel WHERE kind='session' AND expiry>? AND key<>?", now, current),
        "pairingCodes": count("panel WHERE kind='pair' AND expiry>?", now),
        "friendCodes": count("devices WHERE device IS NULL AND active AND expires>?", now),
    }


def read_access(root, session):
    try:
        with closing(access.connect(root)) as db:
            return access_counts(db, access.digest(session), int(time.time()))
    except sqlite3.Error:
        return None


def change_access(root, action, session):
    current = access.digest(session)
    try:
        with closing(access.connect(root)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            now = int(time.time())
            # Another session may have revoked this one since it was authenticated.
            if not db.execute("SELECT 1 FROM panel WHERE kind='session' AND key=? AND expiry>?",
                              (current, now)).fetchone():
                return 401, {"error": "Sign in again."}
            if action == "ops-revoke-browsers":
                # Includes this browser's pairing and any unused pairing code.
                db.execute("DELETE FROM panel WHERE kind IN ('browser','session','pair') AND key<>?", (current,))
            else:
                # A linked device can still hold its code, so match on device, not code.
                db.execute("UPDATE devices SET active=0, code=NULL WHERE device IS NULL AND active")
            return 200, {"access": access_counts(db, current, now)}
    except sqlite3.Error:
        return 503, {"error": "Access could not be changed. Try again shortly."}


def handle(root, data):
    action = data.get("action")
    if action == "ops-overview" or action in ACCESS_ACTIONS:
        session = data.get("session")
        if not isinstance(session, str):
            return 401, {"error": "Sign in again."}
        if action in ACCESS_ACTIONS:
            return change_access(root, action, session)
        return 200, {**overview(), "access": read_access(root, session)}
    check_id = data.get("id")
    if action != "ops-check" or not isinstance(check_id, str) or check_id not in CHECKS:
        return 400, {"error": "Invalid operations request."}
    return 200, check(check_id)
