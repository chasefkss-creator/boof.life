"""Run from this directory: python3 -m unittest test_operations"""

import subprocess
import unittest
from unittest import mock

import operations


class OperationsTest(unittest.TestCase):
    def test_only_fixed_check_ids_run(self):
        for check_id in (None, [], {}, "", "vps", "https://example.com/"):
            status, _ = operations.handle({"action": "ops-check", "id": check_id})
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
