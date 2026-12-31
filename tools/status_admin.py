#!/usr/bin/env python3
"""Loopback-only editor server for status.json. See README.md for usage."""

import argparse
import hmac
import json
import os
import re
import secrets
import tempfile
import threading
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MAX_BODY = 256 * 1024
SERVICE_STATUSES = {"operational", "degraded", "outage", "maintenance", "unknown"}
INCIDENT_STATUSES = {"investigating", "identified", "monitoring", "resolved"}
SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
ISO = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z")
# No percent-encoding, dotfiles or parent segments can match.
ASSET = re.compile(r"/(admin|status)/((?:[A-Za-z0-9_-][A-Za-z0-9._-]*/)*[A-Za-z0-9_-][A-Za-z0-9._-]*)?")
SHARED_ASSETS = {'/site-navigation.css', '/site-navigation.js', '/living-art.css', '/living-art.js', '/showcase.css'}
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}


class HttpError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_keys(value, keys, where):
    require(isinstance(value, dict), f"{where} must be an object")
    require(set(value) == set(keys), f"{where} must have exactly these keys: {', '.join(keys)}")


def check_text(value, limit, where, *, empty=False, multiline=False):
    require(isinstance(value, str), f"{where} must be a string")
    require(empty or value.strip(), f"{where} must not be empty")
    require(len(value) <= limit, f"{where} must be at most {limit} characters")
    for char in value:
        code = ord(char)
        control = code < 32 or 127 <= code < 160
        allowed = multiline and char in "\n\t"
        require(not control or allowed, f"{where} contains a control character")
        require(not 0xD800 <= code <= 0xDFFF, f"{where} contains invalid Unicode")


def check_choice(value, choices, where):
    valid = isinstance(value, str) and value in choices
    require(valid, f"{where} must be one of: {', '.join(sorted(choices))}")


def parse_date(value, where):
    message = f"{where} must be a UTC date like 2026-01-31T12:00:00.000Z"
    require(isinstance(value, str) and ISO.fullmatch(value), message)
    try:
        return datetime.strptime(value, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)
    except ValueError:
        raise ValueError(message) from None


def format_date(value):
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def validate(doc):
    check_keys(doc, ("updatedAt", "services", "incidents"), "document")
    if doc["updatedAt"] is not None:
        parse_date(doc["updatedAt"], "updatedAt")
    services, incidents = doc["services"], doc["incidents"]
    require(isinstance(services, list) and 1 <= len(services) <= 50, "services must be a list of 1 to 50")
    require(isinstance(incidents, list) and len(incidents) <= 500, "incidents must be a list of at most 500")

    service_ids = set()
    for index, service in enumerate(services):
        where = f"services[{index}]"
        check_keys(service, ("id", "name", "status", "description"), where)
        check_text(service["id"], 64, f"{where}.id")
        require(SLUG.fullmatch(service["id"]), f"{where}.id must be a lowercase slug")
        require(service["id"] not in service_ids, f"{where}.id is a duplicate")
        service_ids.add(service["id"])
        check_text(service["name"], 100, f"{where}.name")
        check_choice(service["status"], SERVICE_STATUSES, f"{where}.status")
        check_text(service["description"], 500, f"{where}.description", empty=True, multiline=True)

    incident_ids = set()
    for index, incident in enumerate(incidents):
        where = f"incidents[{index}]"
        keys = ("id", "title", "message", "serviceId", "status", "createdAt", "updatedAt")
        check_keys(incident, keys, where)
        valid_id = isinstance(incident["id"], str) and UUID.fullmatch(incident["id"])
        require(valid_id, f"{where}.id must be a lowercase UUID")
        require(incident["id"] not in incident_ids, f"{where}.id is a duplicate")
        incident_ids.add(incident["id"])
        check_text(incident["title"], 200, f"{where}.title")
        check_text(incident["message"], 5000, f"{where}.message", multiline=True)
        check_choice(incident["serviceId"], service_ids, f"{where}.serviceId")
        check_choice(incident["status"], INCIDENT_STATUSES, f"{where}.status")
        created = parse_date(incident["createdAt"], f"{where}.createdAt")
        updated = parse_date(incident["updatedAt"], f"{where}.updatedAt")
        require(updated >= created, f"{where}.updatedAt is before createdAt")
    return doc


def unique_object(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "JSON contains a duplicate key")
    return result


def parse_document(raw):
    try:
        doc = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
    except (UnicodeDecodeError, json.JSONDecodeError, RecursionError):
        raise ValueError("body must be valid UTF-8 JSON") from None
    return validate(doc)


def encode(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


class Store:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()

    def load(self):
        try:
            return parse_document(self.path.read_bytes())
        except (OSError, ValueError) as error:
            raise HttpError(500, f"status.json on disk is unusable: {error}") from error

    def save(self, doc):
        """Replace the file if doc is based on the version now on disk."""
        with self.lock:
            current = self.load()["updatedAt"]
            if doc["updatedAt"] != current:
                raise HttpError(409, "status.json changed since you loaded it; reload and try again")
            now = datetime.now(timezone.utc)
            if current is not None:
                # Every save needs a new version, even within 1 ms or after a clock change.
                now = max(now, parse_date(current, "updatedAt") + timedelta(milliseconds=1))
            saved = {**doc, "updatedAt": format_date(now)}
            self._write(encode(saved))
            return saved

    def _write(self, data):
        fd, temporary = tempfile.mkstemp(prefix=".status-", suffix=".tmp", dir=self.path.parent)
        try:
            with os.fdopen(fd, "wb") as file:
                file.write(data)
                file.flush()
                os.fchmod(file.fileno(), 0o644)
                os.fsync(file.fileno())
            os.replace(temporary, self.path)
        except BaseException:
            Path(temporary).unlink(missing_ok=True)
            raise


class Handler(BaseHTTPRequestHandler):
    server_version = "status-admin"
    sys_version = ""
    timeout = 15

    def do_GET(self):
        self.dispatch(self.get)

    def do_PUT(self):
        self.dispatch(self.put)

    def dispatch(self, action):
        try:
            action()
        except HttpError as error:
            self.reply(error.code, encode({"error": str(error)}))
        except OSError as error:
            self.log_error("I/O error: %s", error)
            self.reply(500, encode({"error": "could not read or write a file"}))

    def reply(self, code, body, content_type="application/json; charset=utf-8", headers=()):
        try:
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "same-origin")
            self.send_header("Cross-Origin-Resource-Policy", "same-origin")
            for name, value in headers:
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            self.close_connection = True  # The client went away.

    def check_source(self, *, origin_required):
        """Block DNS rebinding (Host) and other websites (Origin)."""
        port = self.server.server_port
        hosts = self.headers.get_all("Host", [])
        if len(hosts) != 1 or hosts[0].lower() not in (f"127.0.0.1:{port}", f"localhost:{port}"):
            raise HttpError(403, "Host not allowed")
        origins = self.headers.get_all("Origin", [])
        if not origins and not origin_required:
            return
        if origins != [f"http://{hosts[0].lower()}"]:
            raise HttpError(403, "Origin not allowed")

    def get(self):
        self.check_source(origin_required=False)
        path = self.path.split("?", 1)[0]
        if path == "/status.json":
            self.reply(200, encode(self.server.store.load()))
        elif path in ("/admin", "/status"):
            self.reply(308, b"", headers=[("Location", path + "/")])
        else:
            self.send_asset(path)

    def send_asset(self, path):
        match = ASSET.fullmatch(path)
        if match:
            base = self.server.root / match[1]
            name = match[2] or "index.html"
        elif path in SHARED_ASSETS:
            base = self.server.root
            name = path[1:]
        else:
            raise HttpError(404, "not found")
        try:
            file = (base / name).resolve(strict=True)
        except (OSError, RuntimeError):
            raise HttpError(404, "not found") from None
        content_type = CONTENT_TYPES.get(file.suffix.lower())
        # The path is resolved, so a symlink cannot expose the rest of the repo.
        if not file.is_relative_to(base) or not file.is_file() or not content_type:
            raise HttpError(404, "not found")
        self.reply(200, file.read_bytes(), content_type)

    def read_body(self):
        lengths = self.headers.get_all("Content-Length", [])
        if self.headers.get("Transfer-Encoding") or len(lengths) != 1:
            raise HttpError(411, "one Content-Length is required")
        if not re.fullmatch(r"[0-9]{1,12}", lengths[0]):
            raise HttpError(400, "bad Content-Length")
        length = int(lengths[0])
        if length > MAX_BODY:
            raise HttpError(413, f"body must be at most {MAX_BODY} bytes")
        body = self.rfile.read(length)
        if len(body) != length:
            raise HttpError(400, "incomplete body")
        return body

    def put(self):
        # Read first: closing a socket with unread data can lose the error reply.
        body = self.read_body()
        self.check_source(origin_required=True)
        if self.path != "/status.json":
            raise HttpError(404, "not found")
        supplied = self.headers.get_all("Authorization", [])
        expected = f"Bearer {self.server.token}".encode()
        if len(supplied) != 1 or not hmac.compare_digest(supplied[0].encode("utf-8", "replace"), expected):
            raise HttpError(401, "missing or wrong bearer token")
        if self.headers.get_content_type() != "application/json":
            raise HttpError(415, "Content-Type must be application/json")
        try:
            doc = parse_document(body)
        except ValueError as error:
            raise HttpError(400, str(error)) from error
        self.reply(200, encode(self.server.store.save(doc)))


class StatusServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, root=ROOT, port=0):
        self.root = Path(root).resolve()
        self.store = Store(self.root / "status.json")
        self.token = secrets.token_urlsafe(32)
        super().__init__(("127.0.0.1", port), Handler)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=0, help="loopback port (default: 0, picks a free port)")
    args = parser.parse_args()
    with StatusServer(port=args.port) as server:
        print(f"Editor: http://127.0.0.1:{server.server_port}/admin/")
        print(f"Token:  {server.token}")
        print("The token lasts until this server stops. Press Ctrl+C to stop.", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print()


if __name__ == "__main__":
    main()
