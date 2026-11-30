import datetime as dt
import itertools
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from app.ops_support import source, refresh

class MySQLSourceTests(unittest.TestCase):
    def feedback_row(self, **changes):
        return dict(dict(assistant_id='1770', create_time='2026-10-19 15:01:31',
                         dialog_node_id='494371', dialog_id='session', user_id='user',
                         simple_name='测试人员', if_user=1, user_question='fixture',
                         if_feedback='-1', feedback_info=None,
                         sync_at=dt.datetime(2026, 10, 19, 16, 50, 27)), **changes)

    def test_feedback_update_uses_latest_batch_and_matching_detail_in_any_order(self):
        old = self.feedback_row(feedback_info='{"content":"old detail"}')
        new = self.feedback_row(if_feedback='1', feedback_info='{"content":"new detail"}',
                                sync_at=dt.datetime(2026, 10, 19, 17, 50, 29))
        for rows in itertools.permutations([old, new, dict(new)]):
            with self.subTest(rows=len(rows)):
                merged = source.merge_question_feedback(rows)
                self.assertEqual(len(merged), 1)
                records = refresh.normalizer.normalize(merged)
                self.assertEqual(records[0]['feedback'], 'positive')
                self.assertEqual(records[0]['comment'], 'new detail')

    def test_newer_feedback_removal_is_respected(self):
        old = self.feedback_row(if_feedback='1', feedback_info='{"content":"old"}')
        new = self.feedback_row(sync_at=dt.datetime(2026, 10, 19, 17, 50, 29))
        records = refresh.normalizer.normalize(source.merge_question_feedback([old, new]))
        self.assertEqual(records[0]['feedback'], 'none')
        self.assertEqual(records[0]['comment'], '')

    def test_latest_batch_conflict_still_blocks_refresh(self):
        for changes in ({'if_feedback': '1'}, {'feedback_info': '{"content":"different"}'}):
            with self.subTest(changes=changes), self.assertRaises(source.SourceError):
                source.merge_question_feedback([self.feedback_row(), self.feedback_row(**changes)])

    def test_identity_conflicts_across_batches_are_not_hidden(self):
        for field, value in [('user_id', 'different'), ('user_question', 'changed'),
                             ('simple_name', '不同名称'), ('if_user', 0), ('assistant_id', '1740')]:
            new = self.feedback_row(**{field: value}, if_feedback='1',
                                    sync_at=dt.datetime(2026, 10, 19, 17, 50, 29))
            with self.subTest(field=field), self.assertRaises(ValueError):
                refresh.normalizer.normalize(source.merge_question_feedback([self.feedback_row(), new]))

    def test_missing_or_invalid_batch_and_unknown_feedback_are_rejected(self):
        for changes in ({'sync_at': None}, {'sync_at': 'invalid'}, {'if_feedback': 'new-enum'}):
            with self.subTest(changes=changes), self.assertRaises(source.SourceError):
                source.merge_question_feedback([self.feedback_row(**changes)])

    def test_feedback_versions_are_selected_independently_for_each_question(self):
        rows = [self.feedback_row(),
                self.feedback_row(if_feedback='1', sync_at=dt.datetime(2026, 10, 19, 17, 50, 29)),
                self.feedback_row(dialog_node_id='second', if_feedback='0')]
        records = refresh.normalizer.normalize(source.merge_question_feedback(rows))
        self.assertEqual({r['id']: r['feedback'] for r in records},
                         {'real-494371': 'positive', 'real-second': 'negative'})

    def test_only_explicit_private_read_only_configuration_is_accepted(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'connection.json'
            connection = {'type': 'mysql', 'host': 'example.invalid', 'username': 'fixture',
                          'password': 'fixture-only', 'readOnly': True}
            path.write_text(json.dumps(connection)); path.chmod(0o600)
            config = {'mysqlConnectionFile': str(path)}
            options = source.load_connection(config)
            self.assertFalse(options['autocommit'])
            self.assertEqual(options['database'], 'sw_ticket')
            path.chmod(0o644)
            with self.assertRaises(source.SourceError):
                source.load_connection(config)
            path.chmod(0o600)
            connection['readOnly'] = False
            path.write_text(json.dumps(connection))
            with self.assertRaises(source.SourceError):
                source.load_connection(config)

    def test_support_owner_is_not_used_as_question_author(self):
        row = dict(assistant_id='1770', create_time='2026-09-29 12:00:00', dialog_node_id='1',
                   dialog_id='session', user_id='shared', simple_name='客户名称', supt_name='负责人员',
                   if_user=0, user_question='fixture', if_feedback=-1, feedback_info=None)
        mapped = source.map_question(row)
        self.assertEqual(mapped['user_name'], '客户名称')
        self.assertEqual(mapped['nick'], '')
        self.assertNotIn('supt_name', mapped)

    def test_confirmed_source_names_are_preserved_and_comparison_stays_in_audit(self):
        records = [{'id': 'real-1', 'name': '非集成模式', 'audience': 'internal'}]
        metadata = source.annotate(records, {'comparisonBaseline': '/not-used'})
        self.assertEqual(records[0]['name'], '非集成模式')
        self.assertEqual(records[0]['audience'], 'internal')
        self.assertNotIn('sourceComparison', metadata)
        self.assertNotIn('identityStatus', records[0])

    def test_bad_final_answer_id_is_rejected(self):
        with self.assertRaises(source.SourceError):
            source.map_answer({'dialog_log_id': 'not-a-number'})

    def answer_row(self, content, last='（补充说明）后到的消息'):
        return dict(assistant_id='2460', dialog_node_id='572623', dialog_log_id='129852',
                    action_content=content, last_content=last)

    def test_follow_up_final_answer_is_appended_after_main_reply_in_any_order(self):
        main, follow = self.answer_row('正式回答'), self.answer_row('（补充说明）后到的消息，结论不变')
        for rows in ([main, follow], [follow, main]):
            merged = source.merge_final_answers(rows)
            self.assertEqual(len(merged), 1)
            self.assertEqual(merged[0]['agent操作'], '正式回答\n\n（补充说明）后到的消息，结论不变')
            self.assertEqual(refresh.checked_answers(merged)['real-572623']['text'], merged[0]['agent操作'])

    def test_single_and_repeated_final_answers_are_unchanged(self):
        row = self.answer_row('正式回答', last=None)
        self.assertEqual(source.merge_final_answers([row, dict(row)])[0]['agent操作'], '正式回答')

    def test_final_answers_without_clear_order_still_block_refresh(self):
        for rows in ([self.answer_row('甲', last=None), self.answer_row('乙', last=None)],
                     [self.answer_row('甲', last='丙'), self.answer_row('乙', last='丙')],
                     [self.answer_row(c, last='丙') for c in ('甲', '乙', '丙')]):
            with self.assertRaises(source.SourceError):
                source.merge_final_answers(rows)

    def test_switching_source_clears_incompatible_metadata(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            row = {'id': 'real-1', 'date': '2026-09-29', 'time': '12:00:00', 'team': 'bi', 'sessionId': 's'}
            first = refresh.publish([row], {}, 1, '2026-09-29 13:00:00', root,
                                    source_metadata={'sourceType': 'mysql', 'sourceTable': source.SOURCE_TABLE,
                                                     'sourceComparison': {}, 'unresolvedIdentityQuestions': 1})
            self.assertNotIn('modelId', first)
            second = refresh.publish([row], {}, 1, '2026-09-29 14:00:00', root)
            self.assertEqual(second['modelId'], 132872)
            self.assertNotIn('sourceTable', second)
            self.assertNotIn('sourceComparison', second)
            self.assertNotIn('unresolvedIdentityQuestions', second)


if __name__ == '__main__':
    unittest.main()
