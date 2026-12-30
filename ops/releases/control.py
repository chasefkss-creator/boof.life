"""VPS Control Center actions called after website admin authentication.

Metrics are read here without privileges. Everything else goes to the root
helper, which owns the allowlists, confirmations and audit log.
"""

import hashlib
import json
import shutil
import socket
import time

SOCKET = "/run/boof-control/control.sock"
TIMEOUT = 12
MAX_REPLY = 131072

# Website action: (helper action, request fields passed on)
HELPER = {
    "control-state": ("state", ()),
    "control-logs": ("logs", ("service",)),
    "control-restart": ("restart", ("service", "confirm")),
    "control-backup": ("backup", ("confirm",)),
    "control-maintenance": ("maintenance", ("minutes", "confirm")),
}
ACTIONS = {"control-metrics", *HELPER}


def read(path):
    with open(path, encoding="ascii") as source:
        return source.read(65536)


def cpu():
    fields = read("/proc/stat").splitlines()[0].split()
    if fields[0] != "cpu" or len(fields) < 9:
        raise ValueError("Unexpected CPU counters")
    ticks = [int(value) for value in fields[1:9]]
    return {"busy": sum(ticks) - ticks[3] - ticks[4], "total": sum(ticks)}  # idle, iowait


def memory():
    values = dict(line.split(":", 1) for line in read("/proc/meminfo").splitlines())
    total, available = (int(values[key].split()[0]) * 1024 for key in ("MemTotal", "MemAvailable"))
    return {"used": total - available, "total": total}


def disk():
    usage = shutil.disk_usage("/")
    return {"used": usage.used, "total": usage.total}


def network():
    # Only default-route interfaces, so tunnels and bridges are not counted twice.
    routes = [line.split() for line in read("/proc/net/route").splitlines()[1:]]
    names = {route[0] for route in routes if route[1] == "00000000" and route[7] == "00000000"}
    if not names:
        raise ValueError("No default route")
    received = sent = 0
    for line in read("/proc/net/dev").splitlines()[2:]:
        name, values = line.split(":", 1)
        if name.strip() in names:
            names.remove(name.strip())
            counters = values.split()
            received += int(counters[0])
            sent += int(counters[8])
    if names:
        raise ValueError("Missing network counters")
    return {"received": received, "sent": sent}


def measure(reader):
    try:
        return reader()
    except (OSError, ValueError, KeyError, IndexError):
        return None


def metrics():
    # CPU and network are running totals. The browser turns them into rates.
    return {
        "clock": time.monotonic(),
        "cpu": measure(cpu),
        "memory": measure(memory),
        "disk": measure(disk),
        "network": measure(network),
    }


def ask(request):
    packet = json.dumps(request).encode()
    if len(packet) > 2048:
        return 400, {"error": "Invalid control request."}
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as connection:
            connection.settimeout(TIMEOUT)
            connection.connect(SOCKET)
            connection.sendall(packet)
            reply = json.loads(connection.recv(MAX_REPLY))
        return int(reply["status"]), reply["body"]
    except (OSError, ValueError, KeyError, TypeError):
        return 503, {"error": "The control helper did not answer. Check the current state before retrying."}


def handle(root, data):
    action = data.get("action")
    if action == "control-metrics":
        return 200, metrics()
    if not isinstance(action, str) or action not in HELPER:
        return 400, {"error": "Invalid control request."}
    session = data.get("session")
    if not isinstance(session, str) or not session:
        return 401, {"error": "Sign in again."}
    name, fields = HELPER[action]
    request = {key: data[key] for key in fields if key in data}
    # The audit log tells sessions apart without storing the session itself.
    request.update(action=name, actor=hashlib.sha256(session.encode("utf-8", "replace")).hexdigest()[:12])
    return ask(request)
