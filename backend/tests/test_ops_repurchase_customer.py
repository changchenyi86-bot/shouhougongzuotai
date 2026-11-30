import datetime as dt
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from app.ops_repurchase import customer as edit

class Cursor:
    def __init__(self, conn): self.conn, self.rowcount = conn, 0
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def execute(self, sql, args=None):
        if sql.startswith('SELECT'):
            self.result = [self.conn.row.copy()] if args is None or args[0] == self.conn.row['simple_name'] else []
        elif sql.startswith('UPDATE'):
            fields = [key for key in edit.LIMITS if f'`{key}`=%s' in sql]
            for key, value in zip(fields, args): self.conn.row[key] = value
            self.rowcount = 1
    def fetchall(self): return self.result

class Connection:
    def __init__(self):
        self.row = {'id': 7, 'simple_name': '客户甲', 'sale_name': '王某', 'contact_name': '甲（微信：账号）；【BI】乙（电话：13800138000）'}
        self.committed = False
    def cursor(self): return Cursor(self)
    def commit(self): self.committed = True
    def rollback(self): pass
    def close(self): pass

class CustomerEditTests(unittest.TestCase):
    def setUp(self):
        self.snapshot = {'customers': [{'customer': '客户甲'}]}
        self.conn = Connection()
        self.patch = patch.object(edit.potential, 'connect', return_value=self.conn)
        self.patch.start()
        self.addCleanup(self.patch.stop)
    def test_only_requested_column_changes(self):
        original = self.conn.row['contact_name']
        result = edit.update(self.snapshot, None, {'customer':'客户甲','customerId':7,'expected':{'sale_name':'王某'},'fields':{'sale_name':'李某'}})
        self.assertEqual(result['fields']['contact_name'], original)
        self.assertEqual(result['fields']['sale_name'], '李某')
        self.assertTrue(self.conn.committed)
    def test_conflict_and_wrong_customer_rejected(self):
        payload = {'customer':'客户甲','customerId':7,'expected':{'contact_name':'旧资料'},'fields':{'contact_name':'新资料'}}
        with self.assertRaises(edit.CustomerEditConflict): edit.update(self.snapshot, None, payload)
        self.assertFalse(self.conn.committed)
        payload['customer'] = '客户乙'
        with self.assertRaises(edit.CustomerEditError): edit.update(self.snapshot, None, payload)
    def test_length_and_unknown_fields_rejected(self):
        payload = {'customer':'客户甲','customerId':7,'expected':{'sale_name':'王某'},'fields':{'sale_name':'甲'*61}}
        with self.assertRaises(edit.CustomerEditError): edit.update(self.snapshot, None, payload)
        payload.update(expected={'responser':''}, fields={'responser':'甲'})
        with self.assertRaises(edit.CustomerEditError): edit.update(self.snapshot, None, payload)
    def test_live_overlay_displays_current_values_and_preserves_other_fields(self):
        snapshot={'customers':[{'customer':'客户甲','support':'支持甲','sales':'旧销售','contact':'旧联系人'}]}
        result=edit.overlay(snapshot,None)['customers'][0]
        self.assertEqual(result['sales'],'王某')
        self.assertEqual(result['contact'],'甲；乙')
        self.assertEqual(result['support'],'支持甲')
        self.assertEqual(snapshot['customers'][0]['sales'],'旧销售')

