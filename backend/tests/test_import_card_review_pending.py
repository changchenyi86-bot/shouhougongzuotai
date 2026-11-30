import importlib.util
import json
import sys
from pathlib import Path

from sqlalchemy import select
from app import cards, db
from app.models import CandidateStatus, KnowledgeCandidate

spec = importlib.util.spec_from_file_location('import_card_review', Path(__file__).resolve().parents[1] / 'scripts/import_card_review_pending.py')
source = importlib.util.module_from_spec(spec)
spec.loader.exec_module(source)


def test_dry_run_apply_repeat_and_review(client, monkeypatch, tmp_path, capsys):
    package = {'version':'v1', 'cards':[
        {'card_id':'card-1','product':'bi','title':'测试标题','question':'怎么处理？','answer':'执行测试步骤。',
         'internal_note':'内部信息','visibility':'internal','must_not':['不要跳步'], 'sources':[{'type':'test'}]},
        {'card_id':'card-2','product':'bi','question':'已审核？','answer':'答'}],
        'pending':[{'card_id':'pending-1', 'clue':'待补'}]}
    events = [{'type':'review','cardId':'card-2'}, {'type':'answer','cardId':'older-id'}]
    p = tmp_path / 'package.json'; p.write_text(json.dumps(package, ensure_ascii=False))
    e = tmp_path / 'events.jsonl'; e.write_text('\n'.join(json.dumps(x) for x in events))
    monkeypatch.setattr(source.auto_review, 'find_duplicate', lambda session, cand: None)
    args = ['import', '--package', str(p), '--events', str(e)]
    monkeypatch.setattr(sys, 'argv', args)
    source.main()
    assert '未审核 1' in capsys.readouterr().out
    monkeypatch.setattr(sys, 'argv', args + ['--dry-run'])
    source.main()
    assert '未写入' in capsys.readouterr().out
    with db.SessionLocal() as session:
        assert not session.scalars(select(KnowledgeCandidate)).all()
    monkeypatch.setattr(sys, 'argv', args + ['--apply'])
    source.main()
    assert '写入 1' in capsys.readouterr().out
    source.main()
    assert '重复跳过 1' in capsys.readouterr().out
    rows = client.get('/api/candidates?view=pending').json()
    assert len(rows) == 1 and rows[0]['suggestion_id'] is None and rows[0]['auto_state'] == 'manual'
    assert '旧纠错卡导入' in rows[0]['reason'] and '禁止事项：不要跳步' in rows[0]['reason']
    assert '{\"card_id\"' not in rows[0]['reason']
    assert rows[0]['customer_question'] == '' and rows[0]['customer_reply'] == ''
    assert client.get('/api/candidates/counts').json()['pending'] == 1
    result = client.post('/api/candidates/' + rows[0]['id'] + '/approve', json={})
    assert result.status_code == 200, result.text
    with db.SessionLocal() as session:
        cand = session.scalar(select(KnowledgeCandidate))
        assert cand.status == CandidateStatus.APPROVED
        card = cards.to_card(cand)
        assert card['visibility'] == 'internal' and card['internal_note'] == '内部信息'
        assert card['must_not'] == ['不要跳步'] and card['sources'] == [{'type':'test'}]


def test_duplicate_existing_knowledge_is_not_imported(client, monkeypatch):
    monkeypatch.setattr(source.auto_review, 'find_duplicate', lambda session, cand: {'title':'已有'})
    with db.SessionLocal() as session:
        result = source.import_cards(session, [{'card_id':'a','question':'问','answer':'答'}])
        assert result['duplicate'] == 1 and result['imported'] == 0
        assert not session.scalars(select(KnowledgeCandidate)).all()
