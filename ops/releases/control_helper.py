"""Root helper for the VPS Control Center.

Install root-owned at /usr/local/lib/boof-control/control_helper.py. Only the
boofbox group can connect. Each request is one packet naming a fixed action;
no caller-supplied text ever becomes part of a command.
"""

import json
import os
import re
import socket
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone

RUNTIME = "/run/boof-control"
SOCKET = RUNTIME + "/control.sock"
MAINTENANCE = RUNTIME + "/maintenance"
AUDIT = "/var/lib/boof-control/audit.jsonl"

SERVICES = {
    "frankly-chat": "frankly-chat.service",
    "game-harbor": "game-harbor.service",
    "game-harbor-public": "game-harbor-public.service",
}
BACKUP = "household-snapshot.service"
BACKUP_TIMER = "household-snapshot.timer"
LOGS = {**SERVICES, "household-snapshot": BACKUP}
MINUTES = (0, 15, 30, 60, 120, 240)  # 0 ends maintenance.

TIMEOUT = 4
COOLDOWN = 30
MAX_REQUEST = 2048
ENV = {"LC_ALL": "C", "TZ": "UTC", "PATH": "/usr/bin:/bin"}
WORD = re.compile(r"[a-z0-9][a-z0-9-]{0,31}")
ACTOR = re.compile(r"[0-9a-f]{12}")
TIMESTAMP = re.compile(r"(?:[A-Za-z]{3} )?(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)(?:\.\d+)? UTC")

SUCCEEDED = "7ad2d189f7e94e70a38c781354912448"
FAILED = "d9b373ed55a64feb8242e02dbe79a49c"
# systemd's own message IDs. Journal text is never returned, only these labels.
EVENTS = {
    "7d4958e842da4a758f6c1cdc7b36dcc5": "Starting",
    "39f53479d3a045ac8e11786248231fbf": "Started or finished",
    "de5b426a63be47a7b6ac3eaac82e2f6f": "Stopping",
    "9d1aaa27d60140bd96365438aad20286": "Stopped",
    "be02cf6855d2428ba40df7e9d022f03d": "Start failed",
    "98e322203f7a4ed290d09fe03c09fe15": "Process exited",
    "5eb03494b6584870a536b337290809b3": "Automatic restart scheduled",
    "fe6faa94e7774663a0da52717891d8ef": "Out of memory",
    SUCCEEDED: "Ended successfully",
    FAILED: "Failed",
}

last_restart = {}


class Refused(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def run(*command):
    return subprocess.run(
        command, capture_output=True, text=True, timeout=TIMEOUT, check=True,
        env=ENV, stdin=subprocess.DEVNULL,
    ).stdout


def timestamp(value):
    match = TIMESTAMP.fullmatch(value or "")
    if not match:
        return None
    try:
        parsed = datetime.strptime(match[1], "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None
    return int(parsed.replace(tzinfo=timezone.utc).timestamp())


def units():
    output = run(
        "/usr/bin/systemctl", "show", "--no-pager",
        "--property=Id,LoadState,ActiveState,SubState,ActiveEnterTimestamp,NextElapseUSecRealtime",
        *SERVICES.values(), BACKUP, BACKUP_TIMER,
    )
    found = {}
    for block in output.split("\n\n"):
        values = dict(line.split("=", 1) for line in block.splitlines() if "=" in line)
        if "Id" in values:
            found[values["Id"]] = values
    return found


def word(value):
    return value if isinstance(value, str) and WORD.fullmatch(value) else ""


def unit_state(values):
    return (values.get("LoadState") == "loaded" and word(values.get("ActiveState"))) or "unknown"


def events(unit, message_ids, limit):
    """Return lifecycle events that PID 1 logged about one fixed unit, newest first."""
    output = run(
        "/usr/bin/journalctl", "--no-pager", "--quiet", "--reverse", f"--lines={limit}",
        "--output=json", "--output-fields=MESSAGE_ID,EXIT_CODE,EXIT_STATUS,UNIT_RESULT",
        "_PID=1", "UNIT=" + unit, *("MESSAGE_ID=" + item for item in message_ids),
    )
    found = []
    for line in output.splitlines():
        entry = json.loads(line)
        message_id = entry.get("MESSAGE_ID")
        if not isinstance(message_id, str) or message_id not in message_ids:
            continue
        details = (word(entry.get(key)) for key in ("EXIT_CODE", "EXIT_STATUS", "UNIT_RESULT"))
        found.append({
            "time": int(entry["__REALTIME_TIMESTAMP"]) // 1000000,
            "event": EVENTS[message_id],
            "detail": " ".join(filter(None, details)),
            "ok": message_id not in (FAILED, "be02cf6855d2428ba40df7e9d022f03d",
                                     "fe6faa94e7774663a0da52717891d8ef"),
        })
    return found


def maintenance():
    try:
        with open(MAINTENANCE, encoding="ascii") as source:
            expiry = int(source.read(32))
    except (OSError, ValueError):
        return None
    return expiry if expiry > time.time() else None


def set_maintenance(minutes):
    if not minutes:
        try:
            os.unlink(MAINTENANCE)
        except FileNotFoundError:
            pass
        return
    temporary = MAINTENANCE + ".new"
    with open(temporary, "w", encoding="ascii") as target:
        target.write(f"{int(time.time()) + minutes * 60}\n")
        os.fchmod(target.fileno(), 0o644)  # The notifier may run as another user.
    os.replace(temporary, MAINTENANCE)


def record(entry):
    # One write of one line, flushed to disk before the caller continues.
    line = json.dumps(entry, separators=(",", ":")).encode() + b"\n"
    descriptor = os.open(AUDIT, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        if os.write(descriptor, line) != len(line):
            raise OSError("Incomplete audit write")
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def recent_audit():
    try:
        with open(AUDIT, "rb") as source:
            source.seek(max(0, source.seek(0, os.SEEK_END) - 16384))
            lines = source.read().splitlines()
    except FileNotFoundError:
        return []
    found = {}
    for line in lines:
        try:
            entry = json.loads(line)
            # The outcome replaces its earlier "requested" line.
            found[entry.pop("id")] = entry
        except (ValueError, KeyError, TypeError, AttributeError):
            continue  # The first line may be cut off.
    return list(found.values())[:-21:-1]


def attempt(reader):
    try:
        return reader()
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        return None


def state():
    found = attempt(units) or {}
    backup = unit_state(found.get(BACKUP, {}))
    return {
        "services": [{
            "id": key,
            "state": unit_state(found.get(unit, {})),
            "detail": word(found.get(unit, {}).get("SubState")),
            "since": timestamp(found.get(unit, {}).get("ActiveEnterTimestamp")),
        } for key, unit in SERVICES.items()],
        "backup": {
            "running": None if backup == "unknown" else backup not in ("inactive", "failed"),
            "next": timestamp(found.get(BACKUP_TIMER, {}).get("NextElapseUSecRealtime")),
            "history": attempt(lambda: events(BACKUP, (SUCCEEDED, FAILED), 14)),
        },
        "maintenance": maintenance(),
        "audit": attempt(recent_audit),
    }


def change(request, action, target, confirm, operation):
    if request.get("confirm") != confirm:
        raise Refused(400, "Confirm this action first.")
    actor = request.get("actor")
    if not isinstance(actor, str) or not ACTOR.fullmatch(actor):
        raise Refused(400, "Invalid control request.")
    entry = {"id": uuid.uuid4().hex, "time": int(time.time()), "actor": actor,
             "action": action, "target": target, "outcome": "requested"}
    try:
        record(entry)
    except OSError:
        raise Refused(503, "The audit log is unavailable, so nothing was changed.") from None
    try:
        operation()
        outcome = "accepted"
    except subprocess.TimeoutExpired:
        outcome = "unconfirmed"
    except (OSError, subprocess.SubprocessError):
        outcome = "failed"
    try:
        record({**entry, "outcome": outcome})
    except OSError:
        print("Audit outcome could not be written:", action, target, outcome, file=sys.stderr, flush=True)
    if outcome != "accepted":
        raise Refused(503, "The change was not confirmed. Check the current state before retrying.")
    return {"accepted": True}


def restart(request):
    key = request.get("service")
    if not isinstance(key, str) or key not in SERVICES:
        raise Refused(400, "That service cannot be restarted here.")

    def operation():
        last_restart[key] = time.monotonic()
        run("/usr/bin/systemctl", "restart", "--no-block", "--no-ask-password", SERVICES[key])

    if time.monotonic() - last_restart.get(key, -COOLDOWN) < COOLDOWN:
        raise Refused(409, "That service was just restarted. Wait 30 seconds.")
    return change(request, "restart", key, "restart:" + key, operation)


def backup(request):
    if time.monotonic() - last_restart.get(BACKUP, -300) < 300:
        raise Refused(409, "A backup was requested recently. Wait five minutes.")
    current = unit_state(units().get(BACKUP, {}))
    if current not in ("inactive", "failed"):
        raise Refused(409, "The backup job is already running or unavailable.")
    def operation():
        run("/usr/bin/systemctl", "start", "--no-block", "--no-ask-password", BACKUP)
        last_restart[BACKUP] = time.monotonic()

    return change(request, "backup", "household-snapshot", "backup", operation)


def change_maintenance(request):
    minutes = request.get("minutes")
    if type(minutes) is not int or minutes not in MINUTES:
        raise Refused(400, "Choose a listed maintenance length.")
    return change(request, "maintenance", f"{minutes} minutes" if minutes else "end",
                  f"maintenance:{minutes}", lambda: set_maintenance(minutes))


def logs(request):
    key = request.get("service")
    if not isinstance(key, str) or key not in LOGS:
        raise Refused(400, "No events are available for that service.")
    return {"service": key, "events": events(LOGS[key], tuple(EVENTS), 40)}


HANDLERS = {
    "state": lambda request: state(),
    "logs": logs,
    "restart": restart,
    "backup": backup,
    "maintenance": change_maintenance,
}


def answer(packet):
    try:
        request = json.loads(packet)
        action = request.get("action") if isinstance(request, dict) else None
        if not isinstance(action, str) or action not in HANDLERS:
            raise Refused(400, "Invalid control request.")
        return {"status": 200, "body": HANDLERS[action](request)}
    except Refused as error:
        return {"status": error.status, "body": {"error": str(error)}}
    except (OSError, ValueError, KeyError, RecursionError, subprocess.SubprocessError):
        return {"status": 503, "body": {"error": "Control information is unavailable."}}


def serve():
    try:
        os.unlink(SOCKET)
    except FileNotFoundError:
        pass
    # SEQPACKET keeps each request whole, so a slow writer cannot hold the helper.
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as listener:
        # The unit runs as root:boofbox, making this socket root:boofbox 0660.
        previous = os.umask(0o117)
        try:
            listener.bind(SOCKET)
        finally:
            os.umask(previous)
        listener.listen(16)
        while True:
            connection, _ = listener.accept()
            with connection:
                try:
                    connection.settimeout(2)
                    packet = connection.recv(MAX_REQUEST + 1)
                    if packet and len(packet) <= MAX_REQUEST:
                        connection.sendall(json.dumps(answer(packet)).encode())
                except OSError:
                    continue


if __name__ == "__main__":
    serve()
