"""Short-lived, in-memory file and text transfers for the paired admin panel."""
import re
import secrets
import threading
import time
from urllib.parse import unquote

PATH = '/boof-access/drop'
MAX_FILE = 32 * 1024 * 1024
MAX_TOTAL = 96 * 1024 * 1024
LIFETIME = 600
lock = threading.Lock()
# Bound upload and download memory, including slow readers.
slots = threading.BoundedSemaphore(2)
entries = {}
ACTIONS = {'drop-list', 'drop-delete'}


def discard(token):
    with lock:
        entry = entries.pop(token, None)
        if entry:
            entry['timer'].cancel()


def details(entry):
    return {k: entry[k] for k in ('name', 'size', 'kind', 'expires')}


def active(token):
    entry = entries.get(token)
    return entry if entry and entry['expires'] > time.time() else None


def manage(data):
    if data['action'] == 'drop-delete':
        key = data.get('key')
        if not isinstance(key, str):
            return 400, {'error': 'Invalid transfer.'}
        discard(key)
    with lock:
        rows = [dict(details(item), key=key, linkUsed=item.get('link_used', False)) for key, item in entries.items() if active(key)]
    return 200, {'items': rows[::-1]}


def upload(handler, root, authenticate):
    session = handler.headers.get('Authorization', '').removeprefix('Bearer ')
    if authenticate(root, {'action': 'drop-upload', 'session': session}) is not True:
        return handler.reply(401, error='Sign in again.')
    if not slots.acquire(blocking=False):
        return handler.reply(503, error='Transfers busy. Try again shortly.')
    try:
        return store(handler, root, authenticate, session)
    finally:
        slots.release()


def store(handler, root, authenticate, session):
    kind = handler.headers.get('X-Drop-Kind')
    name = unquote(handler.headers.get('X-Drop-Name', ''), errors='strict')
    if (kind not in ('file', 'text') or not name or len(name.encode()) > 240
            or name in ('.', '..') or re.search(r'[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]', name)):
        return handler.reply(400, error='Choose a shorter, plain filename.')
    lengths = handler.headers.get_all('Content-Length', [])
    if (len(lengths) != 1 or not re.fullmatch('[0-9]{1,9}', lengths[0])
            or not 0 < int(lengths[0]) <= MAX_FILE or handler.headers.get('Transfer-Encoding')):
        return handler.reply(413, error='Choose a nonempty file up to 32 MiB.')
    size = int(lengths[0])
    if kind == 'text' and size > 65536:
        return handler.reply(413, error='Text can be up to 64 KiB.')
    content = handler.rfile.read(size)
    if len(content) != size:
        return handler.reply(400, error='Incomplete upload.')
    if authenticate(root, {'action': 'drop-upload', 'session': session}) is not True:
        return handler.reply(401, error='Sign in again.')
    key = secrets.token_urlsafe(32)
    timer = threading.Timer(LIFETIME, discard, args=(key,))
    timer.daemon = True
    with lock:
        full = len(entries) >= 12 or size + sum(i['size'] for i in entries.values()) > MAX_TOTAL
        if not full:
            entries[key] = dict(name=name, size=size, kind=kind, expires=int(time.time()) + LIFETIME,
                                timer=timer, content=content)
            timer.start()
    if full:
        return handler.reply(409, error='Transfer storage full. Remove an older transfer first.')
    return handler.reply(200, key=key)


def handle(handler, root, panel):
    if handler.headers.get_all('Origin') != [panel.ORIGIN]:
        return handler.reply(403, error='Forbidden')
    if handler.headers.get_content_type() == 'application/octet-stream':
        return upload(handler, root, panel.authenticate)
    if handler.headers.get_content_type() != 'application/json':
        return handler.reply(415, error='Invalid transfer request.')
    data = handler.object(256)
    key = data.get('key')
    action = data.get('action')
    if not isinstance(key, str) or action not in ('info', 'receive', 'admin-download'):
        return handler.reply(400, error='Invalid transfer request.')
    private = action == 'admin-download'
    if private:
        session = handler.headers.get('Authorization', '').removeprefix('Bearer ')
        if panel.authenticate(root, {'action': action, 'session': session}) is not True:
            return handler.reply(401, error='Sign in again.')
    with lock:
        item = active(key)
        if not item or (not private and (item.get('claimed') or item.get('link_used'))):
            status, reply = 404, {'error': 'Link unavailable. It may be in use, expired, removed or already used.'}
        elif action == 'info':
            status, reply = 200, details(item)
        elif not slots.acquire(blocking=False):
            status, reply = 503, {'error': 'Transfers busy. Try again shortly.'}
        else:
            if not private:
                item['claimed'] = True
            status = None
    if status:
        return handler.reply(status, **reply)
    try:
        result = handler.send(200, item['content'], 'application/octet-stream', Content_Disposition='attachment')
        if not private:
            with lock:
                item['link_used'] = True
        return result
    finally:
        if not private:
            with lock:
                item['claimed'] = False
        slots.release()
