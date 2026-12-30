"""Run from this directory: python3 -m unittest test_operations"""

import hashlib
import sqlite3
import sys
import tempfile
import time
import unittest
import subprocess
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest import mock


def connect(root):
    return sqlite3.connect(root / "access.sqlite3", timeout=5)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


# The real module lives only on the VPS and needs third-party packages.
sys.modules["boof_access"] = SimpleNamespace(connect=connect, digest=digest)

import operations  # noqa: E402


class AccessTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        now = int(time.time())
        with closing(connect(self.root)) as db, db:
            # Same schemas as boof_panel.prepare and boof_access.prepare.
            db.execute("CREATE TABLE panel (key TEXT PRIMARY KEY, kind TEXT, expiry INTEGER)")
            db.execute("""CREATE TABLE devices (
                id TEXT PRIMARY KEY, token TEXT UNIQUE, label TEXT, created INTEGER,
                device TEXT, code TEXT, expires INTEGER, active INTEGER DEFAULT 1)""")
            db.executemany("INSERT INTO panel VALUES (?, ?, ?)", [
                (digest("mine"), "session", now + 900),
                (digest("other"), "session", now + 900),
                (digest("browser-a"), "browser", now + 9000),
                (digest("browser-b"), "browser", now + 9000),
                (digest("old"), "browser", now - 1),
                (digest("12345678"), "pair", now + 600),
            ])
            db.executemany(
                "INSERT INTO devices(id, token, device, code, expires, active) VALUES (?, ?, ?, ?, ?, ?)", [
                    ("pending-a", "t1", None, "c1", now + 600, 1),
                    ("pending-b", "t2", None, "c2", now + 600, 1),
                    ("just-linked", "t3", "d3", "c3", now + 600, 1),
                    ("linked", "t4", "d4", None, now - 600, 1),
                    ("revoked", "t5", "d5", None, now - 600, 0),
                ])

    def rows(self, query):
        with closing(connect(self.root)) as db:
            return db.execute(query).fetchall()

    def act(self, action, session="mine"):
        return operations.handle(self.root, {"action": action, "session": session})

    def test_overview_counts(self):
        with mock.patch.object(operations, "overview", return_value={"sampledAt": 1}):
            self.assertEqual(self.act("ops-overview"), (200, {"sampledAt": 1, "access": {
                "browsers": 2, "otherSessions": 1, "pairingCodes": 1, "friendCodes": 2}}))

    def test_overview_survives_unreadable_access(self):
        with mock.patch.object(operations, "overview", return_value={"sampledAt": 1}), \
                mock.patch.object(operations.access, "connect", side_effect=sqlite3.OperationalError):
            self.assertEqual(self.act("ops-overview"), (200, {"sampledAt": 1, "access": None}))

    def test_revoke_keeps_only_current_session(self):
        before = self.rows("SELECT * FROM panel WHERE key='" + digest("mine") + "'")
        devices = self.rows("SELECT * FROM devices")
        status, reply = self.act("ops-revoke-browsers")
        self.assertEqual(status, 200)
        self.assertEqual(reply["access"], {
            "browsers": 0, "otherSessions": 0, "pairingCodes": 0, "friendCodes": 2})
        # The surviving row is unchanged, so the session is not extended.
        self.assertEqual(self.rows("SELECT * FROM panel"), before)
        self.assertEqual(self.rows("SELECT * FROM devices"), devices)

    def test_cancel_leaves_linked_devices_and_pairings(self):
        kept = "SELECT * FROM devices WHERE device IS NOT NULL ORDER BY id"
        linked, panel = self.rows(kept), self.rows("SELECT * FROM panel")
        status, reply = self.act("ops-cancel-codes")
        self.assertEqual(status, 200)
        self.assertEqual(reply["access"]["friendCodes"], 0)
        self.assertEqual(self.rows("SELECT active, code FROM devices WHERE device IS NULL"),
                         [(0, None), (0, None)])
        self.assertEqual(self.rows(kept), linked)
        self.assertEqual(self.rows("SELECT * FROM panel"), panel)

    def test_only_a_live_session_can_change_access(self):
        panel, devices = self.rows("SELECT * FROM panel"), self.rows("SELECT * FROM devices")
        for action in operations.ACCESS_ACTIONS:
            for session in (None, [], "", "gone", "browser-a", "12345678"):
                self.assertEqual(self.act(action, session)[0], 401, (action, session))
        self.assertEqual(self.rows("SELECT * FROM panel"), panel)
        self.assertEqual(self.rows("SELECT * FROM devices"), devices)

    def test_database_failure_is_reported(self):
        with mock.patch.object(operations.access, "connect", side_effect=sqlite3.OperationalError):
            for action in operations.ACCESS_ACTIONS:
                self.assertEqual(self.act(action)[0], 503)


class OperationsTest(unittest.TestCase):
    def test_only_fixed_check_ids_run(self):
        for check_id in (None, [], {}, "", "vps", "https://example.com/"):
            status, _ = operations.handle(None, {"action": "ops-check", "id": check_id})
            self.assertEqual(status, 400, check_id)

    def test_only_chat_probe_omits_origin(self):
        with mock.patch.object(operations, "build_opener") as opener:
            response = opener.return_value.open.return_value
            response.code = 200
            response.read.return_value = b'{"app":"Frankly"}'
            self.assertTrue(operations.check("frankly-chat")["ok"])
            request = opener.return_value.open.call_args.args[0]
            self.assertEqual(request.full_url,
                             "https://chat.boof.life:8443/app-shelf/family/health")
            self.assertEqual(request.get_method(), "GET")
            self.assertFalse(request.has_header("Origin"))
            operations.check("website")
            request = opener.return_value.open.call_args.args[0]
            self.assertEqual(request.get_header("Origin"), operations.ORIGIN)

    def test_systemctl_runs_once_with_only_fixed_units(self):
        done = subprocess.CompletedProcess([], 0, stdout=(
            "Id=caddy.service\nLoadState=loaded\nActiveState=active\nSubState=running\n\n"
            "Id=household-snapshot.timer\nLoadState=loaded\nActiveState=active\n"
            "LastTriggerUSec=Thu 1970-01-01 00:01:00 UTC\n"
        ))
        with mock.patch.object(operations.subprocess, "run", return_value=done) as run:
            reply = operations.overview()
        run.assert_called_once()
        self.assertEqual(run.call_args.args[0][-11:],
                         [*operations.SERVICES, operations.BACKUP_TIMER])
        states = {item["id"]: item["state"] for item in reply["services"]}
        self.assertEqual(states["caddy.service"], "active")
        self.assertEqual(states["game-harbor.service"], "unknown")
        self.assertEqual(reply["backups"], {"state": "scheduled", "lastRun": 60})

    def test_systemd_failure_is_unknown(self):
        with mock.patch.object(operations.subprocess, "run", side_effect=OSError):
            reply = operations.overview()
        self.assertEqual({item["state"] for item in reply["services"]}, {"unknown"})
        self.assertEqual(reply["backups"], {"state": "unknown", "lastRun": None})

    def test_timestamp(self):
        self.assertEqual(operations.timestamp("Thu 1970-01-01 00:01:00 UTC"), 60)
        for value in (None, "", "n/a", "0", "Thu 1970-01-01 00:01:00 EST",
                      "Thu 1970-99-01 00:01:00 UTC"):
            self.assertIsNone(operations.timestamp(value), value)

    def test_private_links(self):
        # Made-up addresses; real ones belong only in the server's config file.
        self.assertTrue(operations.private_link("jarvis", "http://100.64.0.1:1234/"))
        self.assertTrue(operations.private_link("household", "https://example.example.ts.net:1234/"))
        for key, value in (
            ("jarvis", "http://192.0.2.1/"),
            ("jarvis", "https://100.64.0.1/"),
            ("household", "http://example.example.ts.net/"),
            ("household", "https://user@example.example.ts.net/"),
            ("household", "https://example.com/"),
            ("other", "https://example.example.ts.net/"),
        ):
            self.assertFalse(operations.private_link(key, value), value)


if __name__ == "__main__":
    unittest.main()
