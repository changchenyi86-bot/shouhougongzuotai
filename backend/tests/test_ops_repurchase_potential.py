import datetime as dt
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from app.ops_repurchase import potential

class Cursor:
    def __init__(self,conn): self.conn=conn;self.result=[];self.rowcount=0
    def __enter__(self): return self
    def __exit__(self,*args): return False
    def execute(self,sql,params=None):
        if 'WHERE simple_name=' in sql:
            self.result=[r.copy() for r in self.conn.rows if r['simple_name']==params[0]]
        elif sql.startswith('SELECT id,simple_name,is_potential_customer'):
            self.result=[r.copy() for r in self.conn.rows]
        elif sql.startswith('UPDATE '):
            column,legacy=re.search(r'SET `(recommend_(?:zhishu|platform_agent))`=%s, `(is_potential_(?:bi|platform))`',sql).groups()
            desired,mirror,summary,row_id,old,old_legacy=params
            matched=[r for r in self.conn.rows if r['id']==row_id and r[column]==old and r[legacy]==old_legacy]
            self.rowcount=len(matched)
            for r in matched:r[column]=desired;r[legacy]=mirror;r['is_potential_customer']=summary
    def fetchall(self): return self.result

class Connection:
    def __init__(self,rows):self.rows=[r.copy() for r in rows];self.committed=False;self.rolled_back=False
    def cursor(self):return Cursor(self)
    def commit(self):self.committed=True
    def rollback(self):self.rolled_back=True
    def close(self):pass

class PotentialTest(unittest.TestCase):
    def setUp(self):
        self.alias_patch = patch.dict(potential.ALIASES, {'客户别名': '客户甲'}, clear=True)
        self.alias_patch.start()
        self.addCleanup(self.alias_patch.stop)
        self.snapshot={'customers':[{'customer':'客户别名','groups':['BI']},{'customer':'客户甲','groups':['中台']},{'customer':'客户A','groups':['BI','中台']},{'customer':'待核','groups':['归类待核']}]}
        self.rows=[{'id':i,'simple_name':n,'is_potential_customer':None,'is_potential_bi':None,'is_potential_platform':None,'recommend_zhishu':None,'recommend_platform_agent':None} for i,n in [(1,'客户甲'),(2,'客户A'),(3,'待核')]]
    def test_aliases_share_customer_id_but_product_lines_are_independent(self):
        rows=[self.rows[0] | {'is_potential_customer':1,'is_potential_bi':1,'recommend_zhishu':1},*self.rows[1:]]
        flags=potential.flags_for(self.snapshot,rows)
        self.assertEqual(flags[0]['customerId'],flags[1]['customerId'])
        self.assertTrue(flags[0]['zhishu']);self.assertFalse(flags[0]['agent'])
        self.assertTrue(flags[1]['zhishu']);self.assertFalse(flags[1]['agent'])
    def test_unmapped_and_inconsistent_database_rows_fail_safely(self):
        flags=potential.flags_for(self.snapshot,self.rows[:2]);self.assertIsNone(flags[3]['zhishu'])
        with self.assertRaises(potential.PotentialError):potential.flags_for(self.snapshot,self.rows+[self.rows[0]])
        with self.assertRaises(potential.PotentialError):potential.flags_for(self.snapshot,[self.rows[0] | {'is_potential_customer':1},*self.rows[1:]])
    def test_independent_marks_and_summary(self):
        conn=Connection(self.rows)
        with patch.object(potential,'connect',return_value=conn):
            r=potential.update(self.snapshot,'unused','客户A','zhishu',True,False)
            self.assertTrue(r['flags'][2]['zhishu']);self.assertFalse(r['flags'][2]['agent'])
            r=potential.update(self.snapshot,'unused','客户A','agent',True,False)
            self.assertTrue(r['flags'][2]['zhishu']);self.assertTrue(r['flags'][2]['agent'])
            r=potential.update(self.snapshot,'unused','客户A','zhishu',False,True)
            self.assertFalse(r['flags'][2]['zhishu']);self.assertTrue(r['flags'][2]['agent'])
            self.assertEqual(conn.rows[1]['is_potential_customer'],1)
            r=potential.update(self.snapshot,'unused','客户A','agent',False,True)
            self.assertFalse(r['flags'][2]['agent']);self.assertIsNone(conn.rows[1]['is_potential_customer'])
    def test_conflicts_and_wrong_product_are_rejected(self):
        conn=Connection(self.rows)
        with patch.object(potential,'connect',return_value=conn):
            potential.update(self.snapshot,'unused','客户别名','zhishu',True,False)
            with self.assertRaises(potential.PotentialConflict):potential.update(self.snapshot,'unused','客户别名','zhishu',False,False)
            potential.update(self.snapshot,'unused','客户别名','agent',True,False)
            potential.update(self.snapshot,'unused','待核','zhishu',True,False)
            with self.assertRaises(potential.PotentialError):potential.update(self.snapshot,'unused','客户别名','bi',True,False)
            with self.assertRaises(potential.PotentialError):potential.update(self.snapshot,'unused','名单之外','zhishu',True,False)
