import os
import sqlite3
from contextlib import closing
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, Mock
import alerts
import feedback


class Alerts(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        mute = patch.object(alerts, 'MAINTENANCE', self.root / 'maintenance')
        mute.start()
        self.addCleanup(mute.stop)

    def call(self, action='alerts-list', **args):
        return alerts.handle(self.root, dict(action=action, **args))[1]

    def test_edges(self):
        with alerts.database(self.root) as db:
            for ok in [False, True, False, False, False, True, True]:
                alerts.observe(db, 'Test', ok)
            for version in ['1','1','2','2']:
                alerts.release(db, 'Test', version)
        self.assertEqual([i['category'] for i in self.call()['items']], ['Release','Recovery','Warning'])

    def test_access_and_read_race(self):
        for _ in range(8):
            alerts.login(self.root, None)
        alerts.login(self.root, {'browser':'private'})
        reply = self.call('alerts-read', through=1)
        self.assertEqual([i['unread'] for i in reply['items']], [1,0])
        self.assertNotIn('private', str(reply))

    def test_maintenance(self):
        self.call('alerts-phone', enabled=True)
        with alerts.database(self.root) as db:
            alerts.emit(db, 'Release', 'before')
            alerts.MAINTENANCE.write_text('4102444800')
            for _ in range(3):
                alerts.observe(db, 'Test', False)
        with patch('requests.post') as post:
            alerts.deliver(self.root)
            post.assert_not_called()
        alerts.MAINTENANCE.unlink()
        with alerts.database(self.root) as db:
            alerts.observe(db, 'Test', False)
            alerts.observe(db, 'Test', False)
        self.assertEqual(len(self.call()['items']), 3)
        self.assertIn('still', self.call()['items'][0]['message'])

    def test_backup_state(self):
        with patch('alerts.subprocess.run') as run:
            run.return_value.stdout = 'ActiveState=activating\nResult=success'
            self.assertIsNone(alerts.backup_result())
            run.return_value.stdout = 'ActiveState=failed\nResult=exit-code'
            self.assertFalse(alerts.backup_result())
            run.side_effect = alerts.subprocess.TimeoutExpired('systemctl',4)
            self.assertIsNone(alerts.backup_result())

    def test_public_feedback_delivery_is_independent_and_retried(self):
        fields = ['Game Harbor', '27', 'Android', 'Private report text']
        with alerts.database(self.root) as db:
            alerts.put(db, 'phone-feedback', 'on')
        with closing(sqlite3.connect(self.root/'feedback.sqlite')) as db:
            feedback.open_records(db)
            feedback.insert(db, fields, 'manual')
            db.commit()
        alerts.collect_feedback(self.root)
        self.assertEqual(self.call()['items'], [])
        with closing(sqlite3.connect(self.root/'feedback.sqlite')) as db:
            feedback.open_records(db)
            feedback.insert(db, fields, 'public')
            db.commit()
        alerts.collect_feedback(self.root)
        alerts.collect_feedback(self.root)
        self.assertEqual([row['category'] for row in self.call()['items']], ['Feedback'])
        self.assertFalse(self.call()['enabled'])
        self.call('alerts-phone', enabled=False)
        topic = 'jarvis-' + 'a'*40
        (self.root/'topic').write_text(topic)
        with patch.dict(os.environ, CREDENTIALS_DIRECTORY=str(self.root)), patch('requests.post') as post:
            alerts.MAINTENANCE.write_text('4102444800')
            alerts.deliver(self.root)
            post.assert_not_called()
            alerts.MAINTENANCE.unlink()
            post.side_effect = OSError
            alerts.deliver(self.root)
            post.side_effect = None
            post.return_value = Mock(status_code=200)
            post.return_value.json.return_value = {'topic': topic}
            alerts.deliver(self.root)
            alerts.deliver(self.root)
            self.assertEqual(post.call_count, 2)
            self.assertIn('New feedback arrived', post.call_args.kwargs['data'])
            self.assertNotIn(fields[3], str(post.call_args))
            self.call('alerts-feedback-phone', enabled=False)
            self.assertFalse(self.call()['feedbackEnabled'])

    def test_phone(self):
        (self.root/'topic').write_text('jarvis-'+'a'*40)
        self.assertFalse(self.call()['enabled'])
        self.call('alerts-phone', enabled=True)
        alerts.MAINTENANCE.write_text('4102444800')
        with alerts.database(self.root) as db:
            alerts.emit(db, 'Warning', 'private')
        with patch.dict(os.environ, CREDENTIALS_DIRECTORY=str(self.root)), patch('requests.post') as post:
            alerts.deliver(self.root)
            post.assert_not_called()
            alerts.login(self.root, {'browser':'private'})
            post.side_effect = OSError
            alerts.deliver(self.root)
            self.assertIn('failed', self.call()['delivery'])
            post.side_effect = None
            post.return_value = Mock(status_code=200)
            post.return_value.json.return_value = {'topic':(self.root/'topic').read_text()}
            alerts.deliver(self.root)
            alerts.deliver(self.root)
            self.assertEqual(post.call_count, 2)
            self.assertNotIn('private', str(post.call_args))
            alerts.login(self.root, {'browser':'private'})
            self.call('alerts-phone', enabled=False)
            alerts.deliver(self.root)
            self.assertEqual(post.call_count, 2)


if __name__ == '__main__':
    unittest.main()
