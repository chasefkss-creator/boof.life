"""Run from this directory: python3 -m unittest test_control"""

import json
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import control
import control_helper as helper

ACTOR = "0123456789ab"


class ControlTest(unittest.TestCase):
    def test_only_listed_fields_reach_the_helper(self):
        with mock.patch.object(control, "ask", return_value=(200, {})) as ask:
            control.handle(None, {"action": "control-restart", "session": "secret", "actor": "forged",
                                  "service": "game-harbor", "confirm": "restart:game-harbor", "extra": 1})
        request = ask.call_args.args[0]
        self.assertEqual(set(request), {"action", "actor", "service", "confirm"})
        self.assertEqual(request["action"], "restart")
        self.assertRegex(request["actor"], r"\A[0-9a-f]{12}\Z")
        self.assertNotIn("secret", json.dumps(request))

    def test_bad_actions_and_sessions(self):
        for action in (None, [], "", "restart", "control-shell"):
            self.assertEqual(control.handle(None, {"action": action, "session": "s"})[0], 400)
        self.assertEqual(control.handle(None, {"action": "control-backup"})[0], 401)

    def test_missing_helper_is_reported(self):
        with mock.patch.object(control, "SOCKET", "/nonexistent/control.sock"):
            self.assertEqual(control.handle(None, {"action": "control-state", "session": "s"})[0], 503)

    def test_metrics(self):
        files = {
            "/proc/stat": "cpu  10 1 9 70 10 0 0 0 5 0\ncpu0 1\n",
            "/proc/meminfo": "MemTotal: 100 kB\nMemAvailable: 25 kB\n",
            "/proc/net/route": ("Iface Destination Gateway Flags RefCnt Use Metric Mask\n"
                                "eth0 00000000 01000000 0003 0 0 0 00000000\n"
                                "tailscale0 00004064 0 1 0 0 0 0000C0FF\n"),
            "/proc/net/dev": ("Inter-|\n face |\n lo: 9 0 0 0 0 0 0 0 9 0\n"
                              " eth0: 500 0 0 0 0 0 0 0 700 0\n tailscale0: 8 0 0 0 0 0 0 0 8 0\n"),
        }
        with mock.patch.object(control, "read", side_effect=files.__getitem__):
            result = control.metrics()
        self.assertEqual(result["cpu"], {"busy": 20, "total": 100})
        self.assertEqual(result["memory"], {"used": 75 * 1024, "total": 100 * 1024})
        self.assertEqual(result["network"], {"received": 500, "sent": 700})
        with mock.patch.object(control, "read", side_effect=OSError):
            self.assertIsNone(control.metrics()["cpu"])


class HelperTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.audit, self.maintenance = root / "audit.jsonl", root / "maintenance"
        helper.last_restart.clear()
        for name, value in (("AUDIT", str(self.audit)), ("MAINTENANCE", str(self.maintenance))):
            patch = mock.patch.object(helper, name, value)
            patch.start()
            self.addCleanup(patch.stop)
        patch = mock.patch.object(helper, "run", return_value="")
        self.run_command = patch.start()
        self.addCleanup(patch.stop)

    def ask(self, action, **fields):
        reply = helper.answer(json.dumps({"action": action, "actor": ACTOR, **fields}))
        return reply["status"], reply["body"]

    def outcomes(self):
        return [json.loads(line)["outcome"] for line in self.audit.read_text().splitlines()]

    def test_restart_is_fixed_audited_and_limited(self):
        fields = {"service": "frankly-chat", "confirm": "restart:frankly-chat"}
        self.assertEqual(self.ask("restart", **fields), (200, {"accepted": True}))
        self.run_command.assert_called_once_with(
            "/usr/bin/systemctl", "restart", "--no-block", "--no-ask-password", "frankly-chat.service")
        self.assertEqual(self.outcomes(), ["requested", "accepted"])
        self.assertEqual(self.ask("restart", **fields)[0], 409)
        self.run_command.assert_called_once()

    def test_unlisted_or_unconfirmed_changes_do_nothing(self):
        for service in (None, [], "", "caddy", "frankly-chat.service", "household-snapshot", "--help"):
            self.assertEqual(self.ask("restart", service=service, confirm=f"restart:{service}")[0], 400)
        self.assertEqual(self.ask("restart", service="game-harbor")[0], 400)
        self.assertEqual(self.ask("restart", service="game-harbor", confirm="restart:frankly-chat")[0], 400)
        for minutes in (None, True, "60", 1, -15, 60.0):
            self.assertEqual(self.ask("maintenance", minutes=minutes, confirm=f"maintenance:{minutes}")[0], 400)
        self.run_command.assert_not_called()
        self.assertFalse(self.audit.exists())

    def test_no_change_without_audit(self):
        with mock.patch.object(helper, "record", side_effect=OSError):
            self.assertEqual(self.ask("restart", service="game-harbor", confirm="restart:game-harbor")[0], 503)
        self.run_command.assert_not_called()

    def test_timeout_is_unconfirmed(self):
        self.run_command.side_effect = subprocess.TimeoutExpired("systemctl", 4)
        self.assertEqual(self.ask("restart", service="game-harbor", confirm="restart:game-harbor")[0], 503)
        self.assertEqual(self.outcomes(), ["requested", "unconfirmed"])

    def test_backup_only_starts_when_idle(self):
        shown = "Id=household-snapshot.service\nLoadState=loaded\nActiveState={}\n"
        self.run_command.return_value = shown.format("activating")
        self.assertEqual(self.ask("backup", confirm="backup")[0], 409)
        self.run_command.return_value = shown.format("inactive")
        self.assertEqual(self.ask("backup", confirm="backup")[0], 200)
        self.assertEqual(self.run_command.call_args.args[-1], "household-snapshot.service")
        self.assertEqual(self.ask("backup", confirm="backup")[0], 409)

    def test_maintenance_file(self):
        self.assertEqual(self.ask("maintenance", minutes=15, confirm="maintenance:15")[0], 200)
        expiry = int(self.maintenance.read_text())
        self.assertAlmostEqual(expiry, time.time() + 900, delta=5)
        self.assertEqual(self.maintenance.stat().st_mode & 0o777, 0o644)
        self.assertEqual(helper.maintenance(), expiry)
        self.assertEqual(self.ask("maintenance", minutes=0, confirm="maintenance:0")[0], 200)
        self.assertFalse(self.maintenance.exists())
        self.maintenance.write_text("1\n")
        self.assertIsNone(helper.maintenance())

    def test_logs_never_return_journal_text(self):
        self.run_command.return_value = "\n".join(json.dumps(entry) for entry in (
            {"MESSAGE_ID": helper.FAILED, "UNIT_RESULT": "exit-code", "MESSAGE": "token=hunter2",
             "__REALTIME_TIMESTAMP": "60000000"},
            {"MESSAGE_ID": helper.SUCCEEDED, "UNIT_RESULT": "Password: hunter2",
             "__REALTIME_TIMESTAMP": "50000000"},
            {"MESSAGE_ID": "unknown", "MESSAGE": "hunter2", "__REALTIME_TIMESTAMP": "40000000"},
        ))
        status, body = self.ask("logs", service="game-harbor")
        self.assertEqual(status, 200)
        self.assertNotIn("hunter2", json.dumps(body))
        self.assertEqual(body["events"], [
            {"time": 60, "event": "Failed", "detail": "exit-code", "ok": False},
            {"time": 50, "event": "Ended successfully", "detail": "", "ok": True},
        ])
        self.assertIn("_PID=1", self.run_command.call_args.args)
        self.assertIn("UNIT=game-harbor.service", self.run_command.call_args.args)
        self.assertEqual(self.ask("logs", service="caddy")[0], 400)

    def test_state_survives_systemd_failure(self):
        self.run_command.side_effect = OSError
        status, body = self.ask("state")
        self.assertEqual(status, 200)
        self.assertEqual({item["state"] for item in body["services"]}, {"unknown"})
        self.assertEqual(body["backup"], {"running": None, "next": None, "history": None})

    def test_recent_audit_merges_outcomes(self):
        self.ask("maintenance", minutes=15, confirm="maintenance:15")
        self.ask("maintenance", minutes=0, confirm="maintenance:0")
        with self.audit.open("a") as target:
            target.write("[]\nbroken\n")
        self.assertEqual([(item["target"], item["outcome"]) for item in helper.recent_audit()],
                         [("end", "accepted"), ("15 minutes", "accepted")])

    def test_malformed_requests(self):
        for packet in (b"", b"[]", b"\xff", b"{}", b'{"action":[]}', b'{"action":"shell"}'):
            self.assertIn(helper.answer(packet)["status"], (400, 503))
        self.run_command.assert_not_called()


if __name__ == "__main__":
    unittest.main()
