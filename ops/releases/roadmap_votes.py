"""Anonymous roadmap voting and signed-in totals."""
import re
import sqlite3
import time
from collections import deque
from contextlib import closing
from threading import Lock

PATH = '/boof-access/roadmap'
ACTION = 'roadmap-votes'
ITEMS = {
    'browser-utilities': 'Browser utilities',
    'shared-invites': 'One place to open invites',
    'franks-journey-web': 'Frank’s Journey in the browser',
}
VOTER = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
RATE_SECONDS = 3600
PER_ADDRESS = 12
TOTAL_PER_HOUR = 240
MAX_VOTES = 50_000
writes = deque()
rate_lock = Lock()


def allow_write(address):
    with rate_lock:
        now = time.monotonic()
        while writes and now - writes[0][0] >= RATE_SECONDS:
            writes.popleft()
        if len(writes) >= TOTAL_PER_HOUR or sum(key == address for _, key in writes) >= PER_ADDRESS:
            return False
        writes.append((now, address))
        return True


def snapshot(root, voter=None, item=None, selected=None):
    with closing(sqlite3.connect(root / 'roadmap-votes.sqlite', timeout=2)) as db, db:
        db.execute('BEGIN' if item is None else 'BEGIN IMMEDIATE')
        db.execute('''CREATE TABLE IF NOT EXISTS votes (
            item TEXT NOT NULL, voter TEXT NOT NULL, PRIMARY KEY(item, voter)
        ) WITHOUT ROWID''')
        if item is not None:
            if selected:
                exists = db.execute('SELECT 1 FROM votes WHERE item=? AND voter=?', (item, voter)).fetchone()
                if not exists:
                    if db.execute('SELECT COUNT(*) FROM votes').fetchone()[0] >= MAX_VOTES:
                        return 503, {'error': 'Voting is full. Try again later.'}
                    db.execute('INSERT INTO votes VALUES (?, ?)', (item, voter))
            else:
                db.execute('DELETE FROM votes WHERE item=? AND voter=?', (item, voter))
        counts = dict(db.execute('SELECT item, COUNT(*) FROM votes GROUP BY item'))
        chosen = set()
        if voter:
            chosen = {key for key in ITEMS if db.execute(
                'SELECT 1 FROM votes WHERE item=? AND voter=?', (key, voter)
            ).fetchone()}
        return 200, {'items': [
            {'id': key, 'title': title, 'count': counts.get(key, 0), 'voted': key in chosen}
            for key, title in ITEMS.items()
        ]}


def totals(root):
    try:
        return snapshot(root)
    except sqlite3.Error:
        return 503, {'error': 'Roadmap votes are temporarily unavailable.'}


def public(handler, root, origin):
    if handler.headers.get_all('Origin') != [origin] or handler.headers.get_content_type() != 'application/json':
        return handler.reply(403, error='Vote from boof.life.')
    data = handler.object(512)
    voter, item, selected = (data.get(key) for key in ('voter', 'item', 'selected'))
    if not isinstance(voter, str) or not VOTER.fullmatch(voter):
        return handler.reply(400, error='Invalid browser identifier.')
    if 'item' in data or 'selected' in data:
        if not isinstance(item, str) or item not in ITEMS or type(selected) is not bool:
            return handler.reply(400, error='Choose a roadmap idea.')
        if not allow_write(handler.who()):
            return handler.reply(429, error='Too many votes. Try again later.')
    try:
        status, result = snapshot(root, voter, item, selected)
    except sqlite3.Error:
        status, result = 503, {'error': 'Roadmap votes are temporarily unavailable.'}
    return handler.reply(status, **result)
