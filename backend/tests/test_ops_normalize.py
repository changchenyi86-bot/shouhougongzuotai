import importlib.util, unittest
from pathlib import Path
from app.ops_support import normalize as module

def row(node,name=None,nick='备用名称',assistant='1770',feedback=None):
    return {'dialog_node_id':node,'助手ID':assistant,'提问时间':'2026-09-08 12:00:00','会话id':1,'用户id':99,'nick':nick,'if_user':None,'用户问题':'问题','用户反馈':feedback,'反馈详情':None,'user_name':name}

class NormalizeTests(unittest.TestCase):
    def test_shared_account_keeps_names_separate(self):
        a,b=module.normalize([row(1,'名称甲'),row(2,'名称乙')])
        self.assertNotEqual(a['entityId'],b['entityId'])
    def test_same_name_across_teams_deduplicates(self):
        a,b=module.normalize([row(1,'名称甲'),row(2,'名称甲',assistant='1740')])
        self.assertEqual(a['entityId'],b['entityId']);self.assertNotEqual(a['team'],b['team'])
    def test_join_duplicate_prefers_nonempty_name(self):
        result=module.normalize([row(1),row(1,'名称甲')])
        self.assertEqual(len(result),1);self.assertEqual(result[0]['name'],'名称甲')
    def test_conflicting_feedback_fails(self):
        with self.assertRaises(ValueError):module.normalize([row(1,feedback=1),row(1,feedback=0)])
    def test_feedback_mapping(self):
        for value,expected in [(1,'positive'),(0,'negative'),(-1,'none'),(None,'none')]:
            self.assertEqual(module.normalize([row(1,feedback=value)])[0]['feedback'],expected)
    def test_only_final_answer_and_latest_record(self):
        def answer(id,flag,text):return {'dialog_node_id':1,'id(售后智能体问答日志)':id,'回答详情':flag,'agent操作':text}
        records=[answer(1,'{"finalAnswer":true}','初答'),answer(2,'{"finalAnswer":true}','最终答'),answer(3,'{"finalAnswer":false}','中间日志')]
        self.assertEqual(module.final_answers(records),{'real-1':{'text':'最终答','truncated':False}})
    def test_credential_like_values_are_redacted(self):
        result=module.secret_redact('Bearer '+'x'*40+' password='+'y'*20+' "apiKey": "'+'z'*30+'"')
        self.assertNotIn('x'*40,result);self.assertNotIn('y'*20,result);self.assertNotIn('z'*30,result)

if __name__=='__main__':unittest.main()
