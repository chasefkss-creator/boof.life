"""Run independent probes and retain 30 UTC days of observed results."""
import json
import socket
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.client import HTTPException
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

VPS = "155.138.135.102"
FUNNEL = "https://house.polecat-arctic.ts.net"
ORIGIN = "https://boof.life"


def tcp(port):
    with socket.create_connection((VPS, port), timeout=8) as connection:
        return port != 22 or connection.recv(255).startswith(b"SSH-")


def http(url, *, code=200, text=b"", header=None, post=False):
    request = Request(url, data=b"" if post else None, headers={"Origin": ORIGIN})
    try:
        response = urlopen(request, timeout=8)
    except HTTPError as error:
        response = error
    with response:
        return (response.code == code
                and (header is None or response.headers.get(header[0]) == header[1])
                and (not text or text in response.read(65536)))


def probe(item):
    name, check = item
    try:
        return name, check()
    except (OSError, HTTPException):
        return name, False


CHECKS = {
    "website": lambda: http(ORIGIN, text=b"Game Harbor"),
    "vps": lambda: tcp(22),
    "harbor-community": lambda: tcp(18879),
    "harbor-public": lambda: tcp(18880),
    "harbor-guest": lambda: tcp(18882),
    "harbor-minecraft": lambda: tcp(18881),
    "frankly-downloads": lambda: http(
        "https://downloads.boof.life:8443/frankly-apk",
        code=400, text=b"Download unavailable", post=True),
    "boofbox": lambda: http(
        FUNNEL + "/boofbox/health-check", code=404, header=("X-Boof", "1"), post=True),
    "tailscale": lambda: http(
        FUNNEL + "/boof-life-monitor", code=404, text=b"404 page not found", post=True),
}


def main(path):
    previous = json.loads(path.read_text()) if path.exists() else {}
    with ThreadPoolExecutor() as pool:
        results = dict(pool.map(probe, CHECKS.items()))
    now = datetime.now(timezone.utc)
    today = now.date().isoformat()
    cutoff = (now.date() - timedelta(days=29)).isoformat()
    services = {}
    for name, ok in results.items():
        old_days = previous.get("services", {}).get(name, {}).get("days", {})
        days = {day: counts for day, counts in old_days.items() if cutoff <= day <= today}
        counts = days.setdefault(today, {"passed": 0, "total": 0})
        counts["total"] += 1
        counts["passed"] += int(ok)
        services[name] = {"ok": ok, "days": days}
        print(f"{name}: {'passed' if ok else 'failed'}")
    document = {"checkedAt": now.isoformat(), "services": services}
    path.write_text(json.dumps(document, indent=2) + "\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
