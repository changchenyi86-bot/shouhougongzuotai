import datetime as dt
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from app.ops_repurchase import progress

class Cursor:
    def __init__(self, state): self.state=state; self.result=None
    def __enter__(self): return self
    def __exit__(self,*args): pass
    def execute(self, sql, args=None):
        if sql.startswith('SELECT id,simple_name'): self.result=[{'id':7,'simple_name':'示例客户'}]
        elif sql.startswith('SELECT revision'): self.result={'revision':self.state['revision']}
        elif 'SET revision=revision+1' in sql: self.state['revision']+=1
        elif 'SET trial_note=' in sql: self.state['trial_note']=args[0]
    def fetchall(self): return self.result
    def fetchone(self): return self.result

class Connection:
    def __init__(self,state): self.state=state; self.committed=False; self.rolled_back=False
    def cursor(self): return Cursor(self.state)
    def commit(self): self.committed=True
    def rollback(self): self.rolled_back=True
    def close(self): pass

class TrialNoteTests(unittest.TestCase):
    def setUp(self):
        self.state={'revision':3,'trial_note':'原记录','trial':1,'status':'跟进中'}
        self.conn=Connection(self.state)
        self.snapshot={'customers':[{'customer':'示例客户'}]}
        self.body={'action':'trial_note','customer':'示例客户','product':'zhishu','expectedVersion':3,'trialNote':'  已试用，正在沟通报价  '}
    def update(self):
        with patch.object(progress.potential,'connect',return_value=self.conn):
            return progress.update(self.snapshot,'unused',self.body)
    def test_save_preserves_other_fields_and_uses_revision(self):
        self.assertEqual(self.update(),{'version':4})
        self.assertEqual(self.state,{'revision':4,'trial_note':'已试用，正在沟通报价','trial':1,'status':'跟进中'})
        self.assertTrue(self.conn.committed)
    def test_stale_edit_is_rejected(self):
        self.body['expectedVersion']=2
        with self.assertRaises(progress.ProgressConflict): self.update()
        self.assertEqual(self.state['trial_note'],'原记录')
        self.assertTrue(self.conn.rolled_back)
    def test_invalid_note_is_rejected_before_connecting(self):
        self.body['trialNote']='x'*1001
        with self.assertRaises(progress.ProgressError): self.update()
        self.assertEqual(self.state['revision'],3)

if __name__=='__main__': unittest.main()
