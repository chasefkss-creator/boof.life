import copy
import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path

import status_admin

DATE = "2026-01-31T12:00:00.000Z"
INCIDENT = {
    "id": "7b0c1f0e-3f0a-4c55-9d0e-0a4f3c1b2d11",
    "title": "Test",
    "message": "Line one\nLine two",
    "serviceId": "website",
    "status": "investigating",
    "createdAt": DATE,
    "updatedAt": DATE,
}


class QuietHandler(status_admin.Handler):
    def log_message(self, *args):
        pass


class StatusAdminTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.file = self.root / "status.json"
        self.file.write_bytes((status_admin.ROOT / "status.json").read_bytes())
        # Tests start from a known version, whatever is published.
        self.doc = json.loads(self.file.read_text())
        self.doc.update(updatedAt=None, incidents=[])
        self.doc["services"] = [{"id": "website", "name": "Site", "status": "unknown", "description": ""}]
        self.file.write_text(json.dumps(self.doc))
        for area in ("admin", "status"):
            (self.root / area).mkdir()
            (self.root / area / "index.html").write_text(area)
        (self.root / "admin" / "app.js").write_text("js")
        (self.root / "admin" / "notes.txt").write_text("private")
        (self.root / "admin" / ".hidden.js").write_text("private")
        (self.root / "secret.js").write_text("private")
        (self.root / "site-navigation.js").write_text("nav")
        (self.root / "admin" / "link.js").symlink_to(self.root / "secret.js")

        self.server = status_admin.StatusServer(self.root)
        self.server.RequestHandlerClass = QuietHandler
        self.host = f"127.0.0.1:{self.server.server_port}"
        thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            connection.request(method, path, body, headers or {})
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def put(self, doc, **changes):
        headers = {
            "Host": self.host,
            "Origin": f"http://{self.host}",
            "Authorization": f"Bearer {self.server.token}",
            "Content-Type": "application/json",
        }
        for name, value in changes.items():
            name = name.replace("_", "-")
            if value is None:
                del headers[name]
            else:
                headers[name] = value
        body = doc if isinstance(doc, bytes) else json.dumps(doc).encode()
        status, data = self.request("PUT", "/status.json", body, headers)
        return status, json.loads(data)

    def test_published_file_is_valid(self):
        status_admin.parse_document((status_admin.ROOT / "status.json").read_bytes())

    def test_get_is_public(self):
        status, body = self.request("GET", "/status.json")
        self.assertEqual((status, json.loads(body)), (200, self.doc))

    def test_static_allowlist(self):
        for path in ("/admin/", "/status/", "/admin/app.js", "/admin/app.js?v=1"):
            self.assertEqual(self.request("GET", "/site-navigation.js"), (200, b"nav"))
        self.assertEqual(self.request("GET", "/secret.js")[0], 404)
        self.assertEqual(self.request("GET", path)[0], 200, path)
        self.assertEqual(self.request("GET", "/admin")[0], 308)
        for path in (
            "/", "/secret.js", "/README.md", "/.git/config", "/tools/status_admin.py",
            "/admin/../secret.js", "/admin/%2e%2e/secret.js", "/admin/link.js",
            "/admin/.hidden.js", "/admin/notes.txt", "/admin/missing.js",
        ):
            self.assertEqual(self.request("GET", path)[0], 404, path)

    def test_save_then_stale(self):
        self.doc["incidents"] = [INCIDENT]
        status, saved = self.put(self.doc)
        self.assertEqual(status, 200)
        self.assertIsNotNone(saved["updatedAt"])
        self.assertEqual(saved["incidents"], [INCIDENT])
        self.assertEqual(json.loads(self.file.read_text()), saved)
        self.assertEqual(self.put(self.doc)[0], 409)
        status, again = self.put(saved)
        self.assertEqual(status, 200)
        self.assertGreater(again["updatedAt"], saved["updatedAt"])
        self.assertEqual(list(self.root.glob(".status-*")), [])

    def test_rejects_untrusted_requests(self):
        before = self.file.read_bytes()
        cases = [
            (401, {"Authorization": None}),
            (401, {"Authorization": "Bearer wrong"}),
            (403, {"Origin": None}),
            (403, {"Origin": "null"}),
            (403, {"Origin": "https://boof.life"}),
            (403, {"Origin": f"http://localhost:{self.server.server_port}"}),
            (403, {"Host": "evil.example"}),
            (415, {"Content_Type": "text/plain"}),
        ]
        for expected, changes in cases:
            with self.subTest(changes=changes):
                self.assertEqual(self.put(self.doc, **changes)[0], expected)
        for headers in ({"Host": "evil.example"}, {"Origin": "https://evil.example"}):
            self.assertEqual(self.request("GET", "/status.json", headers=headers)[0], 403)
        self.assertEqual(self.file.read_bytes(), before)

    def test_rejects_invalid_documents(self):
        def changed(edit):
            doc = copy.deepcopy(self.doc)
            doc["incidents"] = [dict(INCIDENT)]
            edit(doc)
            return doc

        cases = [
            b"{", b"[]", b"\xff", b'{"updatedAt":null,"updatedAt":null,"services":[],"incidents":[]}',
            changed(lambda d: d.update(extra=1)),
            changed(lambda d: d.pop("incidents")),
            changed(lambda d: d.update(updatedAt="yesterday")),
            changed(lambda d: d.update(services=[])),
            changed(lambda d: d["services"].append(d["services"][0])),
            changed(lambda d: d["services"][0].update(status="fine")),
            changed(lambda d: d["services"][0].update(status=[])),
            changed(lambda d: d["services"][0].update(name=" ")),
            changed(lambda d: d["services"][0].update(name="\ud800")),
            changed(lambda d: d["incidents"].append(d["incidents"][0])),
            changed(lambda d: d["incidents"][0].update(id="1")),
            changed(lambda d: d["incidents"][0].update(serviceId="missing")),
            changed(lambda d: d["incidents"][0].update(status="outage")),
            changed(lambda d: d["incidents"][0].update(createdAt="2026-02-30T12:00:00.000Z")),
            changed(lambda d: d["incidents"][0].update(createdAt="2026-01-31T12:00:00Z")),
            changed(lambda d: d["incidents"][0].update(updatedAt="2025-01-31T12:00:00.000Z")),
        ]
        before = self.file.read_bytes()
        for index, doc in enumerate(cases):
            with self.subTest(case=index):
                self.assertEqual(self.put(doc)[0], 400)
        self.assertEqual(self.file.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
