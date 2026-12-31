"""Private feedback records shared by paired admin sessions."""
import sqlite3
import time
from contextlib import closing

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
        SELECT id, app, version, platform, message, status, created
        FROM feedback
        WHERE (? = '' OR status = ?) AND (? IS NULL OR id < ?)
        ORDER BY id DESC LIMIT ?
    """, (status, status, before, before, PAGE_SIZE + 1)).fetchall()
    items = [dict(row) for row in rows[:PAGE_SIZE]]
    return {'items': items, 'next': items[-1]['id'] if len(rows) > PAGE_SIZE else None}


def valid_id(value):
    return type(value) is int and 0 < value < 2**63


def handle(root, data):
    action = data['action']
    try:
        with closing(sqlite3.connect(root / 'feedback.sqlite', timeout=3)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("""CREATE TABLE IF NOT EXISTS feedback (
                id INTEGER PRIMARY KEY, app TEXT NOT NULL, version TEXT NOT NULL,
                platform TEXT NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL,
                created INTEGER NOT NULL)""")
            if action == 'feedback-list':
                return 200, list_records(db, data)
            if action == 'feedback-add':
                fields = report_fields(data)
                db.execute("""INSERT INTO feedback (app, version, platform, message, status, created)
                              VALUES (?, ?, ?, ?, 'new', ?)""", (*fields, int(time.time())))
                return 200, {'saved': True}
            item_id, status = data.get('id'), data.get('status')
            if action != 'feedback-status' or not valid_id(item_id) or status not in STATUSES:
                raise ValueError
            result = db.execute('UPDATE feedback SET status=? WHERE id=?', (status, item_id))
            if not result.rowcount:
                return 404, {'error': 'Feedback entry not found.'}
            return 200, {'saved': True}
    except (ValueError, UnicodeError):
        return 400, {'error': 'Check the feedback fields and try again.'}
    except sqlite3.Error:
        return 503, {'error': 'Feedback storage is unavailable. Try again shortly.'}
