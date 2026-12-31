"""Private inbox. A separate VPS timer owns probes and optional Jarvis delivery."""
import os
import re
import shutil
import sqlite3
import subprocess
import time
from contextlib import closing, contextmanager
from pathlib import Path

ACTIONS = {'alerts-list', 'alerts-read', 'alerts-phone', 'alerts-feedback-phone'}
MAINTENANCE = Path('/run/boof-control/maintenance')


@contextmanager
def database(root):
    db = sqlite3.connect(root / 'notifications.sqlite', timeout=3)
    try:
        with db:
            db.execute('BEGIN IMMEDIATE')
            db.execute('CREATE TABLE IF NOT EXISTS state (name TEXT PRIMARY KEY, value TEXT)')
            db.execute('''CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT, stamp INTEGER, category TEXT,
                message TEXT, unread INTEGER, pending INTEGER)''')
            yield db
    finally:
        db.close()


def get(db, key, default=''):
    row = db.execute('SELECT value FROM state WHERE name=?', (key,)).fetchone()
    return row[0] if row else default


def put(db, key, value):
    db.execute('INSERT OR REPLACE INTO state VALUES (?,?)', (key, str(value)))


def muted():
    try:
        return int(MAINTENANCE.read_text().strip()) > time.time()
    except (OSError, ValueError):
        return False


def emit(db, category, message):
    now = int(time.time())
    if category == 'Feedback':
        pending = get(db, 'phone-feedback') == 'on'
    else:
        pending = get(db, 'phone') == 'on' and (category == 'Access' or not muted())
    db.execute('INSERT INTO events VALUES(NULL,?,?,?,1,?)', (now, category, message, pending))
    db.execute('DELETE FROM events WHERE id <= (SELECT max(id)-200 FROM events)')


def login(root, result):
    # No addresses, codes, session identifiers or password material in the inbox.
    try:
        with database(root) as db:
            now = int(time.time())
            if result is None:
                last = int(get(db, 'failure', '0'))
                count = int(get(db, 'attempts', '0')) + 1 if now-last < 900 else 1
                put(db, 'failure', now)
                put(db, 'attempts', count)
                if count >= 3 and now-int(get(db, 'warned', '0')) >= 900:
                    emit(db, 'Access', 'Repeated failed admin sign-ins. Check your browser pairings.')
                    put(db, 'warned', now)
            elif 'browser' in result:
                emit(db, 'Access', 'A new browser paired with the admin panel.')
    except sqlite3.Error:
        pass  # An unavailable inbox must not block sign-in.


def handle(root, data):
    with database(root) as db:
        if data['action'] == 'alerts-read':
            through = data.get('through')
            if type(through) is not int or not 0 < through < 2**63:
                return 400, {'error': 'Invalid message.'}
            db.execute('UPDATE events SET unread=0 WHERE id<=?', (through,))
        if data['action'] == 'alerts-phone':
            if type(data.get('enabled')) is not bool:
                return 400, {'error': 'Choose a delivery setting.'}
            put(db, 'phone', 'on' if data['enabled'] else 'off')
            if not data['enabled']:
                db.execute("UPDATE events SET pending=0 WHERE category<>'Feedback'")
                put(db, 'delivery', '')
        if data['action'] == 'alerts-feedback-phone':
            if type(data.get('enabled')) is not bool:
                return 400, {'error': 'Choose a delivery setting.'}
            put(db, 'phone-feedback', 'on' if data['enabled'] else 'off')
            if not data['enabled']:
                db.execute("UPDATE events SET pending=0 WHERE category='Feedback'")
        rows = db.execute('SELECT id,stamp,category,message,unread FROM events ORDER BY id DESC')
        items = [dict(id=i, stamp=t, category=c, message=m, unread=u) for i,t,c,m,u in rows]
        return 200, dict(items=items, enabled=get(db, 'phone') == 'on',
                         feedbackEnabled=get(db, 'phone-feedback') == 'on', muted=muted(),
                         sampled=int(get(db, 'sampled', '0')), delivery=get(db, 'delivery'))


def observe(db, label, ok, failures=2):
    key = 'bad:' + label
    count = int(get(db, key, '0'))
    if ok and count >= failures:
        emit(db, 'Recovery', label + ' is healthy again.')
    elif not ok and count + 1 == failures:
        emit(db, 'Warning', label + ' needs attention.')
    paused = 'paused:' + label
    if not ok and count + 1 >= failures:
        if muted():
            put(db, paused, 1)
        elif get(db, paused) == '1':
            emit(db, 'Warning', label + ' still needs attention after maintenance.')
            put(db, paused, 0)
    elif ok:
        put(db, paused, 0)
    put(db, key, 0 if ok else min(count+1, failures))


def release(db, product, version):
    previous = get(db, product)
    if previous and previous != version:
        emit(db, 'Release', product + ' ' + version + ' is ready for review.')
    put(db, product, version)


def versions():
    import release_panel
    import requests
    try:
        version = release_panel.frankly('GET', '/release').get('version')
        if isinstance(version, str) and release_panel.VERSION.fullmatch(version):
            yield 'Frankly', version
    except (OSError, ValueError, release_panel.http.client.HTTPException):
        pass
    try:
        response = requests.get('https://api.github.com/repos/chasefkss-creator/game-harbor/releases?per_page=50',
                                timeout=5, allow_redirects=False)
        response.raise_for_status()
        for row in sorted(response.json(), key=lambda r: r.get('published_at') or '', reverse=True):
            files = [a['name'] for a in row['assets'] if a['state']=='uploaded' and a['size']>0]
            if (not row['draft'] and row['published_at'] and 'SHA256SUMS' in files
                    and any(release_panel.HARBOR_FILE.fullmatch(f) and f.lower().endswith('.exe') for f in files)
                    and any(release_panel.HARBOR_FILE.fullmatch(f) and f.lower().endswith('.zip') for f in files)
                    and release_panel.VERSION.fullmatch(row['tag_name'])):
                yield 'Game Harbor', row['tag_name']
                break
    except (OSError, KeyError, TypeError, ValueError, AttributeError):
        pass
    try:
        res = requests.get('https://boof.life/downloads/', timeout=5, allow_redirects=False)
        if res.status_code == 200:
            match = re.search(r'Game-Harbor-Android-Preview-([0-9]{1,9})\.apk', res.text)
            if match:
                yield 'Game Harbor Android', 'Preview ' + match[1]
    except OSError:
        pass


def newest_public_feedback(root):
    path = root / 'feedback.sqlite'
    if not path.exists():
        return 0
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=3)) as db:
        if not any(row[1] == 'source' for row in db.execute('PRAGMA table_info(feedback)')):
            return 0
        return db.execute("SELECT coalesce(max(id),0) FROM feedback WHERE source='public'").fetchone()[0]


def collect_feedback(root):
    latest = newest_public_feedback(root)
    with database(root) as db:
        previous = int(get(db, 'feedback-cursor', '0'))
        if latest > previous:
            emit(db, 'Feedback', 'New feedback arrived. Open Admin → Feedback to review it.')
            put(db, 'feedback-cursor', latest)


def deliver(root):
    import requests
    with database(root) as db:
        restricted = muted()
        last, feedback, other = db.execute(
            """SELECT max(id), max(category='Feedback'), max(category<>'Feedback')
               FROM events WHERE pending=1 AND (?=0 OR category='Access')""",
            (restricted,)).fetchone()
        if not last:
            return
    try:
        topic = (Path(os.environ['CREDENTIALS_DIRECTORY'])/'topic').read_text().strip()
        if not re.fullmatch('jarvis-[0-9a-f]{40}', topic):
            raise ValueError
        message = 'Open boof.life admin to review your alerts.'
        headers = {'Title': 'Jarvis - boof.life'}
        if feedback:
            message = 'New feedback arrived. Open Admin > Feedback to review it.'
            if other:
                message += ' Other alerts are also waiting.'
            headers['Click'] = 'https://boof.life/admin/'
        result = requests.post('https://ntfy.sh/' + topic, data=message,
                               headers=headers, timeout=6, allow_redirects=False)
        sent = result.status_code == 200 and result.json().get('topic') == topic
    except (KeyError, OSError, ValueError, AttributeError):
        sent = False
    with database(root) as db:
        if get(db, 'phone') == 'on' or get(db, 'phone-feedback') == 'on':
            put(db, 'delivery', 'Accepted by ntfy' if sent else 'Delivery failed. Retrying.')
        if sent:
            db.execute("UPDATE events SET pending=0 WHERE id<=? AND (?=0 OR category='Access')",
                       (last, restricted))


def backup_result():
    try:
        result = subprocess.run(['/usr/bin/systemctl','show','household-snapshot.service',
                                 '--property=ActiveState,Result'], check=True,
                                capture_output=True, text=True, timeout=4)
    except (OSError, subprocess.SubprocessError):
        return None
    fields = dict(line.split('=',1) for line in result.stdout.splitlines() if '=' in line)
    if fields.get('ActiveState') in ('inactive','failed') and fields.get('Result'):
        return fields['ActiveState'] == 'inactive' and fields['Result'] == 'success'
    return None


def monitor(root):
    import operations
    from concurrent.futures import ThreadPoolExecutor
    units = operations.units()
    checks = {}
    if units:
        for unit, label in operations.SERVICES.items():
            checks[label + ' service'] = operations.unit_state(units.get(unit, {})) == 'active'
        checks['Backup schedule'] = operations.unit_state(units.get(operations.BACKUP_TIMER, {})) == 'active'
    with ThreadPoolExecutor(4) as pool:
        for result in pool.map(operations.check, operations.CHECKS):
            checks[result['id'] + ' endpoint'] = result['ok']
    backup = backup_result()
    disk = shutil.disk_usage('/')
    checks['VPS disk usage (85% threshold)'] = disk.used < disk.total * .85
    with database(root) as db:
        for label, ok in checks.items():
            observe(db, label, ok)
        if backup is not None:
            observe(db, 'Household backup', backup, 1)
        now = int(time.time())
        put(db, 'sampled', now)
        due = now - int(get(db, 'releases', '0')) >= 600
    if due:
        builds = list(versions())
        with database(root) as db:
            for product, version in builds:
                release(db, product, version)
            put(db, 'releases', now)
    try:
        collect_feedback(root)
    except sqlite3.Error:
        print('Feedback check deferred until the next run.', flush=True)
    deliver(root)


if __name__ == '__main__':
    monitor(Path('/var/lib/boofbox/friends'))
