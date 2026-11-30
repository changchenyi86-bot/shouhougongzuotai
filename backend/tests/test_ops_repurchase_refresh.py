import datetime as dt
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from app.ops_repurchase import refresh as source

class DatabaseRefreshTests(unittest.TestCase):
    def row(self,cid,name,product='',owner='',contact=''):
        return {'id':cid,'simple_name':name,'purchased_sku':product,'responser':owner,'contact_name':contact,'sale_name':'','purchased_source':'AUTO'}
    def test_classification_and_exclusions(self):
        rows=[self.row(1,'甲','NDH','BD-王'),self.row(2,'乙','数开平台'),self.row(3,'丙','有数BI','BI-'+next(iter(source.contacts.EXCLUDED_OWNERS))),self.row(19,'已排除','有数BI','BI-测试')]
        result=source.convert(rows,'2026-11-02T09:00:00+08:00')['customers']
        by_name={r['customer']:r for r in result}
        self.assertEqual(set(by_name),{'甲','乙','丙'})
        self.assertEqual(by_name['甲']['groups'],['中台'])
        self.assertEqual(by_name['乙']['groups'],['归类待核'])
        self.assertEqual(by_name['丙']['groups'],['BI'])
        self.assertEqual(by_name['丙']['support'],'')
    def test_owner_groups_and_contacts(self):
        row=self.row(1,'甲','','BI-张,BD-李','【BI】张三（微信）；李四（微信）')
        c=source.convert([row],'2026-11-02')['customers'][0]
        self.assertEqual(c['groups'],['BI','中台'])
        self.assertEqual(c['support'],'张');self.assertEqual(c['platformSupport'],'李')
        self.assertEqual([x['team'] for x in c['contactDetails']],['BI','中台'])
    def test_duplicate_identity_is_rejected(self):
        with self.assertRaises(ValueError): source.convert([self.row(1,'甲'),self.row(2,'甲')],'2026-11-02')
        with self.assertRaises(ValueError): source.convert([self.row(1,'甲'),self.row(1,'乙')],'2026-11-02')
    def test_scope_controls_membership_and_product_line(self):
        scope={'customers':{'甲':['BI'],'原排除':['中台']},'readAt':'2026-11-12','deferredCount':14}
        data=source.convert([self.row(1,'甲','NDH'),self.row(19,'原排除','有数BI'),self.row(2,'其他')],'2026-11-12',scope)
        self.assertEqual({x['customer']:x['groups'] for x in data['customers']},{'甲':['BI'],'原排除':['中台']})
        self.assertEqual(data['scopeReadAt'],'2026-11-12')
        with self.assertRaises(ValueError):source.convert([self.row(1,'甲')],'2026-11-12',scope)
    def test_failed_read_preserves_previous_file(self):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'data.json';path.write_text('{"old":true}')
            with patch.object(source,'read_db',side_effect=ValueError('failed')):
                with self.assertRaises(ValueError):source.refresh('unused',path)
            self.assertEqual(json.loads(path.read_text()),{'old':True})

if __name__=='__main__':unittest.main()
