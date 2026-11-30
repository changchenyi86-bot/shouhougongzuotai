import datetime as dt
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from app.ops_support import refresh as r

MARK = {'sourceRawRows': 10, 'sourceLatestSync': '2026-09-29 14:00:00'}
CURRENT = dt.datetime(2026, 9, 29, 15, 0, tzinfo=r.TZ)


class AutomaticRefreshTests(unittest.TestCase):
    def test_same_batch_skips_but_new_batch_or_count_change_refreshes(self):
        meta = {'sourceType': 'mysql', **MARK}
        self.assertEqual(r.should_refresh(MARK, meta, CURRENT), (False, 'unchanged'))
        for changed in [{**MARK, 'sourceRawRows': 11}, {**MARK, 'sourceLatestSync': '2026-09-29 14:50:00'}]:
            self.assertEqual(r.should_refresh(changed, meta, CURRENT), (True, 'changed'))

    def test_recent_batch_waits_then_retries_without_advancing_applied_version(self):
        mark = {**MARK, 'sourceLatestSync': '2026-09-29 14:59:30'}
        meta = {'sourceType': 'mysql', **MARK}
        self.assertEqual(r.should_refresh(mark, meta, CURRENT), (False, 'settling'))
        self.assertEqual(r.should_refresh(mark, meta, CURRENT + dt.timedelta(minutes=10)), (True, 'changed'))
        self.assertEqual(meta['sourceLatestSync'], MARK['sourceLatestSync'])

    def test_same_batch_keeps_snapshot_and_success_version(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder); state = directory / 'state'; data = state
            state.mkdir()
            (state / 'config.json').write_text(json.dumps({'source': 'mysql'}))
            snapshot = data / 'real-snapshot.json'
            snapshot.write_text(json.dumps({'metadata': {'sourceType': 'mysql', 'syncedAt': 'previous-version', **MARK}, 'entries': []}))
            before = snapshot.read_bytes()
            with patch.object(r, 'LOCAL', data), \
                    patch.object(r.mysql_source, 'watermark', return_value=MARK), patch.object(r.mysql_source, 'fetch') as full_fetch:
                result = r.run_refresh(True)
            self.assertEqual(result['reason'], 'unchanged'); full_fetch.assert_not_called()
            self.assertEqual(snapshot.read_bytes(), before)
            status = json.loads((state / 'status.json').read_text())
            self.assertEqual(status['syncedAt'], 'previous-version')
            self.assertEqual(status['state'], 'succeeded')

    def test_probe_failure_preserves_snapshot_and_is_retriable(self):
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder); (state / 'config.json').write_text(json.dumps({'source': 'mysql'}))
            snapshot = state / 'real-snapshot.json'; snapshot.write_text('{"metadata":{},"entries":[]}')
            before = snapshot.read_bytes()
            with patch.object(r, 'LOCAL', state), \
                    patch.object(r.mysql_source, 'watermark', side_effect=r.mysql_source.SourceError('fixture offline')):
                self.assertEqual(r.run_refresh(True)['state'], 'failed')
            self.assertEqual(snapshot.read_bytes(), before)
            self.assertEqual(json.loads((state / 'auto-check.json').read_text())['state'], 'failed')

    def test_batch_change_during_fetch_preserves_snapshot_and_retries(self):
        for changed in [{**MARK, 'sourceRawRows': 11}, {**MARK, 'sourceLatestSync': '2026-09-29 14:50:00'}]:
            with self.subTest(changed=changed), tempfile.TemporaryDirectory() as folder:
                state = Path(folder); (state / 'config.json').write_text(json.dumps({'source': 'mysql'}))
                snapshot = state / 'real-snapshot.json'
                snapshot.write_text('{"metadata":{"syncedAt":"previous-version"},"entries":[]}')
                before = snapshot.read_bytes()
                with patch.object(r, 'LOCAL', state), \
                        patch.object(r, 'now', return_value=CURRENT.isoformat()), \
                        patch.object(r.mysql_source, 'watermark', return_value=MARK), \
                        patch.object(r.mysql_source, 'fetch', return_value=([], [], [], changed)), \
                        patch.object(r, 'publish') as publish:
                    result = r.run_refresh(True)
                self.assertEqual(result['state'], 'failed'); publish.assert_not_called()
                self.assertEqual(snapshot.read_bytes(), before)
                self.assertEqual(json.loads((state / 'auto-check.json').read_text())['state'], 'failed')


if __name__ == '__main__':
    unittest.main()
