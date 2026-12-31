import tempfile
import unittest
import uuid
from email.message import Message
from pathlib import Path
from unittest.mock import patch

import roadmap_votes


class Request:
    def __init__(self, body, origin='https://boof.life', address='192.0.2.1'):
        self.data = body
        self.headers = Message()
        self.headers['Origin'] = origin
        self.headers['Content-Type'] = 'application/json'
        self.address = address

    def object(self, limit):
        return self.data

    def who(self):
        return self.address

    def reply(self, status, **body):
        return status, body


class RoadmapVotesTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        roadmap_votes.writes.clear()
        self.addCleanup(roadmap_votes.writes.clear)
        self.voter = str(uuid.uuid4())
        self.item = next(iter(roadmap_votes.ITEMS))

    def request(self, data, **kwargs):
        return roadmap_votes.public(Request(data, **kwargs), self.root, 'https://boof.life')

    def test_add_repeat_reload_and_remove(self):
        vote = {'voter': self.voter, 'item': self.item, 'selected': True}
        for _ in range(2):
            status, result = self.request(vote)
            self.assertEqual(status, 200)
            self.assertEqual((result['items'][0]['count'], result['items'][0]['voted']), (1, True))
        _, own = self.request({'voter': self.voter})
        self.assertTrue(own['items'][0]['voted'])
        _, other = self.request({'voter': str(uuid.uuid4())})
        _, admin = roadmap_votes.totals(self.root)
        self.assertEqual(other['items'], admin['items'])
        self.assertEqual((other['items'][0]['count'], other['items'][0]['voted']), (1, False))
        _, result = self.request({**vote, 'selected': False})
        self.assertEqual((result['items'][0]['count'], result['items'][0]['voted']), (0, False))

    def test_origin_and_fields(self):
        vote = {'voter': self.voter, 'item': self.item, 'selected': True}
        self.assertEqual(self.request(vote, origin='https://example.org')[0], 403)
        for payload in ({**vote, 'item': []}, {**vote, 'selected': 1}, {**vote, 'voter': ''}):
            self.assertEqual(self.request(payload)[0], 400)
        self.assertFalse((self.root / 'roadmap-votes.sqlite').exists())

    def test_rate_limit_and_storage_cap(self):
        vote = {'voter': self.voter, 'item': self.item, 'selected': True}
        with patch.object(roadmap_votes, 'PER_ADDRESS', 1), patch.object(roadmap_votes, 'MAX_VOTES', 1):
            self.assertEqual(self.request(vote)[0], 200)
            self.assertEqual(self.request({**vote, 'selected': False})[0], 429)
            self.assertEqual(self.request({'voter': self.voter})[0], 200)
            new_vote = {**vote, 'voter': str(uuid.uuid4())}
            self.assertEqual(self.request(new_vote, address='192.0.2.2')[0], 503)
