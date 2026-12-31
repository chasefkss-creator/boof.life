"""Restricted release actions called after website admin authentication."""

import http.client
import json
import re
import socket
import time
from contextlib import closing
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import boof_access as access
import operations
import drop_store
import alerts
import control
import feedback
import roadmap_votes

FRANKLY_SOCKET = "/run/frankly-release-panel/admin.sock"
ORIGIN = "https://boof.life"
FRANKLY_URL = "https://downloads.boof.life:8443/frankly-apk"
HARBOR_BASE = "https://github.com/chasefkss-creator/game-harbor/releases/download/"
VERSION = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}")
HARBOR_FILE = re.compile(
    r"Game-Harbor-Lighthouse-(?:Preview-[0-9]+-)?(?:Setup-x64\.exe|linux-x64\.zip)", re.I
)
COMPANION_FILE = re.compile(r"Game-Harbor-Android-Preview-[0-9]{1,9}\.apk", re.I)
CODE = re.compile(r"[0-9]{12}")
TARGETS = {"harbor": {"windows", "linux", "android"}, "frankly": {"android"}}
ACTIONS = {"release-info", "release-issue", "release-check", "release-review",
           "release-reviewed"} | operations.ACTIONS | drop_store.ACTIONS | alerts.ACTIONS | control.ACTIONS | feedback.ACTIONS | {roadmap_votes.ACTION}


class FranklyConnection(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(FRANKLY_SOCKET)


def frankly(method, path):
    with closing(FranklyConnection("localhost", timeout=4)) as connection:
        connection.request(method, path, b"" if method == "POST" else None)
        with connection.getresponse() as response:
            if response.status != 200:
                raise ValueError("Frankly issuer did not return success")
            result = json.loads(response.read(2048))
    if not isinstance(result, dict):
        raise ValueError("Invalid Frankly response")
    return result


def check_handoff(data):
    product = data.get("product")
    if product == "frankly":
        # A malformed form reaches the installer without guessing or consuming a code.
        request = Request(FRANKLY_URL, data=b"", headers={
            "Origin": ORIGIN, "Content-Type": "application/x-www-form-urlencoded",
        })
        try:
            with urlopen(request, timeout=5):
                return {"passed": False}
        except HTTPError as error:
            with error:
                return {"passed": error.code == 400 and b"Download unavailable." in error.read(256)}
    version, name = data.get("version"), data.get("filename")
    pattern = COMPANION_FILE if data.get("target") == "android" else HARBOR_FILE
    if product != "harbor" or not valid(VERSION, version) or not valid(pattern, name):
        raise ValueError("Invalid Game Harbor asset")
    with urlopen(Request(f"{HARBOR_BASE}{version}/{name}", method="HEAD"), timeout=6) as response:
        return {"passed": response.status == 200}


def valid(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value)


def review(root, data, *, save=False):
    product, version, target = (data.get(key) for key in ("product", "version", "target"))
    if (not isinstance(product, str) or not valid(VERSION, version)
            or not isinstance(target, str) or target not in TARGETS.get(product, ())):
        raise ValueError("Invalid build or platform")
    with closing(access.connect(root)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS release_reviews (
            product TEXT, version TEXT, target TEXT, tested INTEGER,
            PRIMARY KEY (product, version, target)
        )""")
        key = (product, version, target)
        if save:
            if type(data.get("tested")) is not bool:
                raise ValueError("Invalid review result")
            if data["tested"]:
                db.execute("INSERT OR REPLACE INTO release_reviews VALUES (?, ?, ?, ?)",
                           (*key, int(time.time())))
                db.execute("""DELETE FROM release_reviews WHERE rowid IN (
                    SELECT rowid FROM release_reviews ORDER BY tested DESC, rowid DESC
                    LIMIT -1 OFFSET 200
                )""")
            else:
                db.execute("DELETE FROM release_reviews WHERE product=? AND version=? AND target=?", key)
        row = db.execute("SELECT tested FROM release_reviews WHERE product=? AND version=? AND target=?",
                         key).fetchone()
    return {"testedAt": row[0] if row else None}


def handle(root, data):
    action = data["action"]
    if action == roadmap_votes.ACTION:
        return roadmap_votes.totals(root)
    if action in feedback.ACTIONS:
        return feedback.handle(root, data)
    if action in alerts.ACTIONS:
        return alerts.handle(root, data)
    if action in control.ACTIONS:
        return control.handle(root, data)
    if action in drop_store.ACTIONS:
        return drop_store.manage(data)
    if action in operations.ACTIONS:
        return operations.handle(root, data)
    try:
        if action == "release-info":
            info = frankly("GET", "/release")
            if not valid(VERSION, info.get("version")):
                raise ValueError("Invalid Frankly build")
            return 200, {"version": info["version"]}
        if action == "release-reviewed":
            return 200, review(root, data)
        if action == "release-review":
            return 200, review(root, data, save=True)
        if action == "release-check":
            return 200, check_handoff(data)
        if action == "release-issue":
            result = frankly("POST", "/issue")
            if not valid(CODE, result.get("code")) or result.get("seconds") != 600:
                raise ValueError("Invalid Frankly code response")
            return 200, {"code": result["code"], "expires": int(time.time()) + result["seconds"] - 2}
        return 400, {"error": "Invalid release action."}
    except (ValueError, KeyError):
        return 400, {"error": "The release or platform could not be verified."}
    except (OSError, http.client.HTTPException):
        return 503, {"error": "Could not reach the release service. Try again shortly."}
