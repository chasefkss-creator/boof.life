"""Public write-only intake and private feedback management."""
import sqlite3
import time
from collections import deque
from threading import Lock
from contextlib import closing

PATH = '/boof-access/feedback'
PUBLIC_LIMIT = 4
TOTAL_LIMIT = 60
RATE_WINDOW = 3600
submissions = deque()
rate_lock = Lock()

ACTIONS = {'feedback-list', 'feedback-add', 'feedback-status'}
STATUSES = ('new', 'reviewed', 'closed')
PAGE_SIZE = 30


def report_fields(data):
    fields = []
    for key, limit in [('app', 60), ('version', 48), ('platform', 48), ('message', 1500)]:
        value = data.get(key, '')
        if not isinstance(value, str) or len(value) > limit or '\x00' in value:
            raise ValueError
        fields.append(value.strip())
    if not fields[0] or not fields[3]:
        raise ValueError
    return fields


def list_records(db, data):
    status, before = data.get('status', ''), data.get('before')
    if status not in ('', *STATUSES) or (before is not None and not valid_id(before)):
        raise ValueError
    rows = db.execute("""
        SELECT id, app, version, platform, message, status, created, source
        FROM feedback
        WHERE (? = '' OR status = ?) AND (? IS NULL OR id < ?)
        ORDER BY id DESC LIMIT ?
    """, (status, status, before, before, PAGE_SIZE + 1)).fetchall()
    items = [dict(row) for row in rows[:PAGE_SIZE]]
    return {'items': items, 'next': items[-1]['id'] if len(rows) > PAGE_SIZE else None}


def valid_id(value):
    return type(value) is int and 0 < value < 2**63


def open_records(db):
    db.row_factory = sqlite3.Row
    db.execute('BEGIN IMMEDIATE')
    db.execute("""CREATE TABLE IF NOT EXISTS feedback (
        id INTEGER PRIMARY KEY, app TEXT NOT NULL, version TEXT NOT NULL,
        platform TEXT NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL,
        created INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'manual')""")
    if not any(row['name'] == 'source' for row in db.execute('PRAGMA table_info(feedback)')):
        db.execute("ALTER TABLE feedback ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'")


def insert(db, fields, source):
    db.execute("""INSERT INTO feedback (app, version, platform, message, status, created, source)
                  VALUES (?, ?, ?, ?, 'new', ?, ?)""", (*fields, int(time.time()), source))


def allow_submission(address):
    with rate_lock:
        now = time.monotonic()
        while submissions and now - submissions[0][0] >= RATE_WINDOW:
            submissions.popleft()
        if len(submissions) >= TOTAL_LIMIT or sum(ip == address for _, ip in submissions) >= PUBLIC_LIMIT:
            return False
        submissions.append((now, address))
        return True


def public(handler, root, origin):
    if handler.headers.get_all('Origin') != [origin] or handler.headers.get_content_type() != 'application/json':
        return handler.reply(403, error='Submit feedback from boof.life.')
    data = handler.object(4096)
    try:
        fields = report_fields(data)
        if data.get('website', ''):
            raise ValueError
        for value in fields:
            value.encode('utf-8')
    except ValueError:
        return handler.reply(400, error='Check the feedback fields and try again.')
    if not allow_submission(handler.who()):
        return handler.reply(429, error='Too many submissions. Try again later.')
    try:
        with closing(sqlite3.connect(root / 'feedback.sqlite', timeout=3)) as db, db:
            open_records(db)
            insert(db, fields, 'public')
    except sqlite3.Error:
        return handler.reply(503, error='Feedback is unavailable. Try again shortly.')
    return handler.reply(201, saved=True)


def handle(root, data):
    action = data['action']
    try:
        with closing(sqlite3.connect(root / 'feedback.sqlite', timeout=3)) as db, db:
            open_records(db)
            if action == 'feedback-list':
                return 200, list_records(db, data)
            if action == 'feedback-add':
                insert(db, report_fields(data), 'manual')
                return 200, {'saved': True}
            item_id, status = data.get('id'), data.get('status')
            if action != 'feedback-status' or not valid_id(item_id) or status not in STATUSES:
                raise ValueError
            result = db.execute('UPDATE feedback SET status=? WHERE id=?', (status, item_id))
            if not result.rowcount:
                return 404, {'error': 'Feedback entry not found.'}
            return 200, {'saved': True}
    except ValueError:
        return 400, {'error': 'Check the feedback fields and try again.'}
    except sqlite3.Error:
        return 503, {'error': 'Feedback storage is unavailable. Try again shortly.'}
