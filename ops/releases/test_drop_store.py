"""Run with python3 -B ops/releases/test_drop_store.py."""
import io
import unittest
from concurrent.futures import ThreadPoolExecutor
from email.message import Message
from types import SimpleNamespace
from unittest.mock import patch

import drop_store as drop


class Request:
    def __init__(self, body=b'', **params):
        self.headers = Message()
        self.headers['Origin'] = 'https://boof.life'
        self.headers['Content-Type'] = 'application/json' if params else 'application/octet-stream'
        self.headers['Content-Length'] = str(len(body))
        self.headers['X-Drop-Kind'] = 'file'
        self.headers['X-Drop-Name'] = 'file.bin'
        self.headers['Authorization'] = 'Bearer fixture'
        self.rfile = io.BytesIO(body)
        self.params = params

    def object(self, size):
        return self.params

    def reply(self, status, **data):
        return status, data

    def send(self, status, body, *args, **kwargs):
        return status, body

    def run(self):
        panel = SimpleNamespace(ORIGIN='https://boof.life',
                                authenticate=lambda root, data: data['session'] == 'fixture')
        return drop.handle(self, None, panel)


class Transfers(unittest.TestCase):
    def tearDown(self):
        for token in list(drop.entries):
            drop.discard(token)

    def test_single_use(self):
        status, uploaded = Request(b'hello').run()
        self.assertEqual(status, 200)
        self.assertEqual(Request(action='info', **uploaded).run()[1]['size'], 5)
        with ThreadPoolExecutor(2) as pool:
            reads = list(pool.map(lambda _: Request(action='receive', **uploaded).run(), range(2)))
        self.assertEqual(sorted(status for status, _ in reads), [200, 404])
        self.assertIn((200, b'hello'), reads)

    def test_admin_inbox_survives_downloads_and_one_time_link(self):
        _, uploaded = Request(b'hello').run()
        admin = Request(action='admin-download', **uploaded)
        signed_out = Request(action='admin-download', **uploaded)
        del signed_out.headers['Authorization']
        self.assertEqual(signed_out.run()[0], 401)
        self.assertEqual(admin.run(), (200, b'hello'))
        self.assertEqual(Request(action='receive', **uploaded).run(), (200, b'hello'))
        self.assertEqual(Request(action='receive', **uploaded).run()[0], 404)
        self.assertEqual(admin.run(), (200, b'hello'))
        listed = drop.manage({'action': 'drop-list'})[1]['items'][0]
        self.assertTrue(listed['linkUsed'])
        with patch('drop_store.time.time', return_value=listed['expires']):
            self.assertEqual(admin.run()[0], 404)
            self.assertEqual(drop.manage({'action': 'drop-list'})[1]['items'], [])

    def test_interruption_and_capacity(self):
        _, uploaded = Request(b'data').run()
        req = Request(action='receive', **uploaded)
        with patch.object(req, 'send', side_effect=BrokenPipeError), self.assertRaises(BrokenPipeError):
            req.run()
        with drop.slots, drop.slots:
            self.assertEqual(Request(action='info', **uploaded).run()[0], 200)
            self.assertEqual(req.run()[0], 503)
        self.assertEqual(req.run(), (200, b'data'))

    def test_expired_removed_and_oversize(self):
        _, uploaded = Request(b'hello').run()
        with patch('drop_store.time.time', return_value=drop.entries[uploaded['key']]['expires']):
            self.assertEqual(Request(action='receive', **uploaded).run()[0], 404)
        self.assertEqual(drop.manage(dict(action='drop-delete', **uploaded))[1]['items'], [])
        self.assertEqual(Request(action='info', **uploaded).run()[0], 404)
        with patch.object(drop, 'MAX_FILE', 1):
            self.assertEqual(Request(b'hello').run()[0], 413)

    def test_reject_untrusted_upload(self):
        req = Request(b'data')
        del req.headers['Authorization']
        self.assertEqual(req.run()[0], 401)
        self.assertEqual(req.rfile.tell(), 0)
        req = Request(b'data')
        req.headers.replace_header('Origin', 'https://example.org')
        self.assertEqual(req.run()[0], 403)
        req = Request(b'data')
        req.headers.replace_header('X-Drop-Name', '..%2Fx')
        self.assertEqual(req.run()[0], 400)


if __name__ == '__main__':
    unittest.main()
