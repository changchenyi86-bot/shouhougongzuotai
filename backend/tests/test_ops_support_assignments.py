import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from app.ops_support import assignments as source

class AssignmentsTest(unittest.TestCase):
 def test_distinct_team_owner_customer_and_exclusions(self):
  rows=[{'customer_name':'甲','assignee':'王','product_type':'有数BI'}, {'customer_name':'甲','assignee':'王','product_type':'知数'}, {'customer_name':'甲','assignee':'张','product_type':'数开平台'}, {'customer_name':'DEMO','assignee':'张','product_type':'数开平台'}, {'customer_name':'','assignee':'王','product_type':'有数BI'}]
  assignments,bad=source.normalize(rows)
  self.assertEqual(len(assignments),2);self.assertEqual(bad,1)
  self.assertEqual({x['team'] for x in assignments},{'bi','platform'})
 def test_no_valid_rows_and_missing_credentials_do_not_return_false_empty(self):
  with self.assertRaises(source.AssignmentError):source.normalize([])
  with self.assertRaises(source.AssignmentError):source.fetch('/not-a-config')
 def test_current_task_attribution_is_deduplicated_and_excluded_owner_is_not_moved(self):
  rows=[{'customer_name':'中信信用卡','assignee':'姜瑜','product_type':'有数BI'},
        {'customer_name':'中信信用卡','assignee':'姜瑜','product_type':'知数'},
        {'customer_name':'其他客户','assignee':'易永洁','product_type':'有数BI'},
        {'customer_name':'其他客户','assignee':'张','product_type':'数开平台'}]
  assignments,invalid=source.normalize(rows)
  self.assertEqual(invalid,0)
  self.assertEqual(assignments,[{'team':'bi','owner':'姜瑜','customer':'中信信用卡'},
                                {'team':'platform','owner':'张','customer':'其他客户'}])
if __name__=='__main__':unittest.main()
