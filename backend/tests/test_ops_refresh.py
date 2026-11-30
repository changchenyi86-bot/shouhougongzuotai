import fcntl
import json
import signal
import time
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from app.ops_support import refresh as r, source

class RefreshTests(unittest.TestCase):
    def test_short_status_probe_does_not_skip_refresh(self):
        with patch.object(r.fcntl,'flock',side_effect=[BlockingIOError(),None]),patch.object(r.time,'sleep'):
            self.assertTrue(r.acquire_refresh_lock(object()))
        with patch.object(r.fcntl,'flock',side_effect=BlockingIOError()),patch.object(r.time,'sleep'):
            self.assertFalse(r.acquire_refresh_lock(object()))

    def test_final_answer_json_whitespace_and_conflict(self):
        row={'dialog_node_id':1,'id(售后智能体问答日志)':2,'回答详情':'{"finalAnswer": true}','agent操作':'已回答'}
        self.assertEqual(r.checked_answers([row])['real-1']['text'],'已回答')
        with self.assertRaises(r.SyncError):r.checked_answers([row,{**row,'agent操作':'不同回答'}])

    def test_answer_write_failure_preserves_previous_snapshot(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);path=root/'public/data/real-snapshot.json';path.parent.mkdir(parents=True)
            old={'metadata':{'syncedAt':'old'},'entries':[{'id':'real-1'}]};path.write_text(json.dumps(old))
            record={'id':'real-1','date':'2026-09-08','time':'12:00:00','team':'bi','sessionId':'a'}
            with patch.object(r,'atomic_json',side_effect=OSError('disk full')):
                with self.assertRaises(OSError):r.publish([record],{'real-1':{'text':'answer'}},1,'2026-09-09 00:00:00',root)
            self.assertEqual(json.loads(path.read_text()),old)

    def test_missing_historical_question_does_not_publish(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);path=root/'public/data/real-snapshot.json';path.parent.mkdir(parents=True)
            old={'entries':[{'id':'old'}]};path.write_text(json.dumps(old))
            with self.assertRaises(r.SyncError):r.publish([{'id':'new'}],{},1,'2026-09-09 00:00:00',root)
            self.assertEqual(json.loads(path.read_text()),old)

    def test_aggregate_mismatch_rejected(self):
        with self.assertRaises(r.SyncError):r.reconcile([{'team':'bi','audience':'external'}],[{'助手ID':1770,'if_user':0,'问答节点数':2}])

    def test_missing_previous_answer_blocks_publish(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);path=root/'public/data/real-snapshot.json';path.parent.mkdir(parents=True)
            record={'id':'real-1','date':'2026-09-08','time':'12:00:00','team':'bi','sessionId':'s'}
            old={'entries':[record],'metadata':{'answersPath':'/data/answers/{date}.json'}}
            path.write_text(json.dumps(old));answers=path.parent/'answers';answers.mkdir()
            (answers/'2026-09-08.json').write_text(json.dumps({'real-1':{'text':'answer'}}))
            with self.assertRaises(r.SyncError):r.publish([record],{},1,'2026-09-09 00:00:00',root)
            self.assertEqual(json.loads(path.read_text()),old)

    def test_date_correction_creates_new_answer_generation(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            one={'id':'real-1','date':'2026-09-07','time':'12:00:00','team':'bi','sessionId':'a'}
            two={**one,'id':'real-2'}
            answers={'real-1':{'text':'one'},'real-2':{'text':'two'}}
            first=r.publish([one,two],answers,2,'2026-09-09 00:00:00',root)
            old_file=root/'public'/first['answersPath'].replace('{date}','2026-09-07').lstrip('/')
            before=old_file.read_bytes()
            second=r.publish([{**one,'date':'2026-09-08'},two],answers,2,'2026-09-09 01:00:00',root)
            self.assertNotEqual(first['answersPath'],second['answersPath'])
            self.assertEqual(old_file.read_bytes(),before)

    def test_external_data_directory_is_used_for_previous_answers(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)/'release'; shared=Path(d)/'shared/data'
            one={'id':'real-1','date':'2026-09-07','time':'12:00:00','team':'bi','sessionId':'a'}
            first=r.publish([one],{'real-1':{'text':'one'}},1,'2026-09-09 00:00:00',root,data_dir=shared)
            before=(shared/'real-snapshot.json').read_bytes()
            with self.assertRaises(r.SyncError):r.publish([one],{},1,'2026-09-09 01:00:00',root,data_dir=shared)
            self.assertEqual((shared/'real-snapshot.json').read_bytes(),before)
            second=r.publish([one],{'real-1':{'text':'updated'}},1,'2026-09-09 01:00:00',root,data_dir=shared)
            self.assertNotEqual(first['answersPath'],second['answersPath'])
            self.assertFalse((root/'public/data').exists())

    def test_overrun_fails_keeps_snapshot_and_releases_lock(self):
        # 15 分钟上限：把 900 秒的闹钟缩成 0.2 秒，验证超时后失败、旧快照不动、锁已释放
        previous_handler = signal.getsignal(signal.SIGALRM)
        def alarm(seconds):
            signal.setitimer(signal.ITIMER_REAL, 0.2 if seconds else 0)
        try:
            with tempfile.TemporaryDirectory() as d:
                state=Path(d); snapshot=state/'real-snapshot.json'
                snapshot.write_text('{"metadata":{"syncedAt":"previous"},"entries":[]}'); before=snapshot.read_bytes()
                with patch.object(r,'LOCAL',state), patch.object(r.signal,'alarm',side_effect=alarm), \
                        patch.object(r.mysql_source,'fetch',side_effect=lambda *a, **k: time.sleep(5)):
                    started=time.monotonic(); result=r.run_refresh()
                self.assertLess(time.monotonic()-started, 3)
                self.assertEqual(result['state'],'failed')
                self.assertEqual(result['message'],'更新超过15分钟，已保留旧数据，请稍后重试。')
                self.assertEqual(snapshot.read_bytes(),before)
                self.assertEqual(json.loads((state/'status.json').read_text())['state'],'failed')
                with (state/'refresh.lock').open('a') as lock:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        finally:
            signal.setitimer(signal.ITIMER_REAL, 0)
            signal.signal(signal.SIGALRM, previous_handler)

    def test_full_refresh_publishes_snapshot_then_rejects_lost_history(self):
        def question(node, assistant, if_user, name, at):
            return {'assistant_id':assistant,'create_time':at,'dialog_node_id':node,'dialog_id':node*10,'user_id':node,
                    'simple_name':name,'if_user':if_user,'user_question':'怎么导出报表','if_feedback':1,
                    'feedback_info':None,'sync_at':'2026-11-30 08:00:00'}
        rows=[question(11,1770,0,'客户甲','2026-11-29 10:00:00'), question(12,1740,1,'同事乙','2026-11-30 07:00:00')]
        raw=source.merge_question_feedback(rows)
        answer_rows=source.merge_final_answers([{'assistant_id':1770,'dialog_node_id':11,'dialog_log_id':'101',
                                                 'action_content':'点右上角导出','last_content':None}])
        aggregate=[{'助手ID':1770,'if_user':0,'问答节点数':1},{'助手ID':1740,'if_user':1,'问答节点数':1}]
        meta={'sourceType':'mysql','sourceName':source.SOURCE_TABLE,'sourceRawRows':2,'sourceLatestSync':'2026-11-30 08:00:00'}
        with tempfile.TemporaryDirectory() as d:
            state=Path(d)
            with patch.object(r,'LOCAL',state), \
                    patch.object(r.mysql_source,'fetch',side_effect=lambda *a, **k: (raw, answer_rows, aggregate, dict(meta))):
                result=r.run_refresh()
            self.assertEqual((result['state'],result['totalQuestions'],result['answerCount']),('succeeded',2,1))
            snapshot=json.loads((state/'real-snapshot.json').read_text())
            self.assertEqual({e['id'] for e in snapshot['entries']},{'real-11','real-12'})
            self.assertEqual(snapshot['metadata']['sourceType'],'mysql')
            self.assertNotIn('modelId',snapshot['metadata'])
            answers_file=state/snapshot['metadata']['answersPath'].replace('{date}','2026-11-29').removeprefix('/data/')
            self.assertEqual(json.loads(answers_file.read_text()),{'real-11':{'text':'点右上角导出','truncated':False}})
            self.assertEqual(json.loads((state/'status.json').read_text())['state'],'succeeded')
            before=(state/'real-snapshot.json').read_bytes()
            fewer=source.merge_question_feedback(rows[:1])
            with patch.object(r,'LOCAL',state), \
                    patch.object(r.mysql_source,'fetch',side_effect=lambda *a, **k: (fewer, answer_rows, aggregate[:1], dict(meta))):
                result=r.run_refresh()
            self.assertEqual(result['state'],'failed')
            self.assertEqual(result['message'],'历史提问数量出现缺失，已保留旧数据，请核查源数据变化。')
            self.assertEqual((state/'real-snapshot.json').read_bytes(),before)

if __name__=='__main__':unittest.main()
