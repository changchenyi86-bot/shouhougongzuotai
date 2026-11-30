import datetime as dt
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from app.ops_repurchase import churn

class ExpiryTest(unittest.TestCase):
    def test_end_day_and_multiple_tasks(self):
        today = dt.date(2026,11,4)
        def task(name, product, due):
            return {'customer_name':name,'product_type':product,'due_at':due,'assignee':'owner'}
        tasks = [task('expired','有数BI',dt.datetime(2026,11,3,23,59,59)),
                 task('today','有数BI',dt.datetime(2026,11,4)),
                 task('missing','有数BI',None),
                 task('multiple','有数BI',dt.datetime(2026,11,3)),
                 task('multiple','有数BI',dt.datetime(2026,11,5)),
                 task('platform','数开平台',dt.datetime(2026,11,5))]
        found = churn.active_task_matches(tasks,today)
        self.assertNotIn(('expired','BI'),found)
        self.assertNotIn(('missing','BI'),found)
        self.assertIn(('today','BI'),found)
        self.assertIn(('multiple','BI'),found)
        self.assertIn(('platform','平台'),found)
        self.assertNotIn(('platform','BI'),found)

    def test_read_preserves_manual_and_expired_auto_status(self):
        today = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()
        def row(i,name,status=None,remark=''):
            return {'source_row':i,'industry':'其他','customer':name,'product':'BI','stage':'维保','annual_income':1,'status':status,'remark':remark,'version':1 if status else 0,'loss_years':None,'historical_exception':False,'excluded':False}
        rows=[row(3,'old'),row(4,'good'),row(5,'manual','lost','keep')]+[row(i,'filler'+str(i)) for i in range(6,278)]
        rows[2]['loss_years']='2024,2025';rows[2]['historical_exception']=True
        rows[-1]['excluded']=True
        tasks=[{'customer_name':'old','product_type':'有数BI','assignee':'owner','due_at':today-dt.timedelta(days=1)},
               {'customer_name':'good','product_type':'有数BI','assignee':'owner','due_at':today},
               {'customer_name':'manual','product_type':'有数BI','assignee':'owner','due_at':today}]
        class Cursor:
            def __enter__(self): return self
            def __exit__(self,*args): pass
            def execute(self,query): self.query=query
            def fetchall(self): return tasks if 'ops_portal_prod.ops_tasks' in self.query else rows
        class Conn:
            def cursor(self): return Cursor()
            def rollback(self): pass
            def close(self): pass
        with patch.object(churn.potential,'connect',return_value=Conn()):
            result=churn.read('unused')['rows']
        self.assertEqual([(r['status'],r['taskMatched']) for r in result[:3]],[('pending',False),('retained',True),('lost',True)])
        self.assertEqual(result[2]['remark'],'keep')
        self.assertEqual(result[2]['priorLossYears'],[2024,2025])
        self.assertTrue(result[2]['includePriorLoss'])
        self.assertEqual(len(result),274)
        self.assertNotIn(rows[-1]['source_row'],[r['id'] for r in result])

if __name__ == '__main__': unittest.main()
