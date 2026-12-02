"""工单：建单附的截图识别、建好后补附件、提到 EP 后泡泡通知研发。"""
import base64
import json
from uuid import UUID

import pytest

PNG = b'\x89PNG\r\n\x1a\n' + b'0' * 64
BODY = '场景：问答\n环境与版本：生产\n实际现象：打开报表报 500\n预期结果：恢复\n影响范围：一人\n证据：截图\n处理诉求：排查原因'


def upload(client, name='报错.png', data=PNG, **params):
    r = client.post('/api/attachments', params=params, files={'file': (name, data, 'image/png')})
    assert r.status_code == 201, r.text
    return r.json()['id']


def new_ticket(client, **extra):
    me = client.get('/api/auth/me').json()['id']
    opt = client.get('/api/tickets/options').json()
    body = {'title': '【测试客户】【知数/智能问答】报表 500', 'kind': 'rd_support', 'assignee_id': me, 'product': '知数',
            'module': opt['modules']['知数'][0], 'category': opt['categories'][0], 'customer': '测试客户',
            'customer_version': 'LTS9.26', 'body': BODY} | extra
    r = client.post('/api/tickets', json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_add_attachments_after_create(client):
    first = upload(client)
    t = new_ticket(client, attachment_ids=[first])
    assert [a['id'] for a in t['attachments']] == [first]
    second = upload(client, '日志.txt', b'error log')
    r = client.post(f"/api/tickets/{t['id']}/attachments", json={'attachment_ids': [first, second, second]})
    assert r.status_code == 200, r.text
    detail = r.json()
    assert {a['id'] for a in detail['attachments']} == {first, second}
    assert any(e['kind'] == 'attachments_added' and '1 个' in e['text'] for e in detail['events'])
    # 都已经在了：不再记一条
    again = client.post(f"/api/tickets/{t['id']}/attachments", json={'attachment_ids': [first]}).json()
    assert sum(e['kind'] == 'attachments_added' for e in again['events']) == 1
    missing = client.post(f"/api/tickets/{t['id']}/attachments", json={'attachment_ids': ['00000000-0000-0000-0000-000000000000']})
    assert missing.status_code == 422
    assert client.post(f"/api/tickets/{t['id']}/attachments", json={'attachment_ids': []}).status_code == 422


def test_uploaded_screenshot_recognized_for_prefill(client, fake_llm, monkeypatch):
    from app.ai import media
    from app.tickets.schemas import TicketPrefill

    seen = []

    def parse(data, attachment, timeout):
        seen.append(attachment.filename)
        return 'NullPointerException at ReportService', 'fake-vision'

    monkeypatch.setattr(media, '_parse', parse)
    plain = upload(client, '发群里的图.png')  # 不带 recognize：照旧不识别
    aid = upload(client, recognize='true')
    assert seen == ['报错.png']
    fake_llm.results[TicketPrefill] = TicketPrefill(title='报错', kind='rd_support', body=BODY)
    r = client.post('/api/tickets/prefill', json={'text': '客户打开报表报错', 'attachment_ids': [aid, plain], 'source': 'manual'})
    assert r.status_code == 200, r.text
    prompt = fake_llm.generated[-1][1]
    assert 'NullPointerException at ReportService' in prompt
    # 没带 recognize 的那张，整理时也补着识别（同事自己附在工单里的）
    assert seen == ['报错.png', '发群里的图.png']
    assert {a['id'] for a in r.json()['attachments']} == {aid, plain}


def token(app_id='860826508'):
    claims = base64.urlsafe_b64encode(json.dumps({'appId': app_id, 'exp': 4102444800}).encode()).decode().rstrip('=')
    return f'h.{claims}.s'


@pytest.fixture
def popo_robot(tmp_path, monkeypatch):
    from app import popo
    from app.config import settings

    robot = tmp_path / 'robot.json'
    robot.write_text(json.dumps({'appKey': 'k', 'appSecret': 's'}))
    monkeypatch.setattr(settings, 'popo_robot_file', str(robot))
    monkeypatch.setattr(settings, 'popo_card_template', 'series_1')
    monkeypatch.setattr(popo, '_token', None)
    calls = []
    state = {'fail': None}

    def post(endpoint, body, token_value=None):
        calls.append((endpoint, body, token_value))
        if endpoint == '/token':
            return {'accessToken': state.get('token') or token()}
        if state['fail']:
            raise state['fail']
        return {'msgInfo': {body['receiver']: 'm1'}}

    monkeypatch.setattr(popo, '_post', post)
    return SimpleState(calls, state)


class SimpleState:
    def __init__(self, calls, state):
        self.calls, self.state = calls, state

    def sends(self):
        return [c for c in self.calls if c[0] == '/im/send-msg']


def test_ep_filed_notifies_rd_by_popo_card(client, popo_robot):
    t = new_ticket(client)
    opt = client.get('/api/tickets/options').json()
    assert opt['popo_ready'] is True and opt['rd_contacts'] == []
    r = client.post(f"/api/tickets/{t['id']}/ep", json={'ep_number': '44957', 'rd_contact': ' ZhangSan '})
    assert r.status_code == 200, r.text
    detail = r.json()
    assert detail['notify'] == {'ok': True, 'to': 'zhangsan@corp.netease.com'}
    assert detail['rd_contact'] == 'zhangsan@corp.netease.com' and detail['status'] == 'wait_rd'
    assert any(e['kind'] == 'rd_notified' for e in detail['events'])
    [(_, body, tok)] = popo_robot.sends()
    assert tok == token() and body['receiver'] == 'zhangsan@corp.netease.com' and body['msgType'] == 'card'
    card = body['message']['publicVariableMap']
    assert card['title'].startswith('【工单请处理】【测试客户】') and card['state'] == 'closed' and card['options'] == []
    assert '打开报表报 500' in card['body'] and '排查原因' in card['body'] and 'LTS9.26' in card['body']
    assert '[Ticket-44957](https://overmind-project.netease.com/v2/my_workbench/ticketdetail/Ticket-44957)' in card['body']
    assert card['result'].startswith('售后对接人：') and t['number'] not in card['result'] and '工作台工单' not in card['result']
    assert 'https://overmind-project.netease.com/v2/my_workbench/ticketdetail/Ticket-44957' in body['message']['options']['compatibleMessage']
    assert client.get('/api/tickets/options').json()['rd_contacts'] == ['zhangsan@corp.netease.com']
    # 再通知一次（换个人）
    again = client.post(f"/api/tickets/{t['id']}/notify-rd", json={'rd_contact': 'lisi@corp.netease.com'}).json()
    assert again['notify']['ok'] and again['rd_contact'] == 'lisi@corp.netease.com'
    assert len(popo_robot.sends()) == 2
    # 令牌只换一次
    assert sum(c[0] == '/token' for c in popo_robot.calls) == 1


def test_rd_notify_failure_keeps_ticket(client, popo_robot):
    from app import popo

    popo_robot.state['fail'] = popo.PopoUnreachable('连不上泡泡开放平台（ConnectTimeout）')
    t = new_ticket(client)
    r = client.post(f"/api/tickets/{t['id']}/ep", json={'ep_number': 'Ticket-1', 'rd_contact': 'wangwu'})
    assert r.status_code == 200, r.text
    detail = r.json()
    assert detail['notify']['ok'] is False and '连不上' in detail['notify']['error']
    assert detail['ep_number'] == 'Ticket-1' and detail['status'] == 'wait_rd'
    assert any(e['kind'] == 'rd_notify_failed' for e in detail['events'])
    assert len(popo_robot.sends()) == 1  # 网络异常不重试，免得发两遍
    # 接口明确报错：换新令牌重试一次
    popo_robot.state['fail'] = None
    calls = {'n': 0}
    original = popo._post

    def flaky(endpoint, body, token_value=None):
        if endpoint == '/im/send-msg':
            calls['n'] += 1
            if calls['n'] == 1:
                raise popo.PopoError('泡泡返回错误（HTTP 200，errcode=401）')
        return original(endpoint, body, token_value)

    popo._post = flaky
    try:
        ok = client.post(f"/api/tickets/{t['id']}/notify-rd", json={'rd_contact': 'wangwu'}).json()
    finally:
        popo._post = original
    assert ok['notify']['ok'] and calls['n'] == 2


def test_rd_contact_validation(client, popo_robot, monkeypatch):
    from app.config import settings

    t = new_ticket(client)
    bad = client.post(f"/api/tickets/{t['id']}/ep", json={'ep_number': '1', 'rd_contact': '张三 李四'})
    assert bad.status_code == 422
    # 校验没过，单号也不记
    assert client.get(f"/api/tickets/{t['id']}").json()['ep_number'] is None
    monkeypatch.setattr(settings, 'popo_robot_file', '')
    assert client.get('/api/tickets/options').json()['popo_ready'] is False
    off = client.post(f"/api/tickets/{t['id']}/ep", json={'ep_number': '1', 'rd_contact': 'zhangsan'})
    assert off.status_code == 422 and '泡泡' in off.json()['detail']
    # 不填研发照常记单号
    plain = client.post(f"/api/tickets/{t['id']}/ep", json={'ep_number': '1', 'rd_contact': ''})
    assert plain.status_code == 200 and 'notify' not in plain.json()


def test_popo_rejects_wrong_robot(tmp_path, monkeypatch):
    from app import popo
    from app.config import settings

    robot = tmp_path / 'robot.json'
    robot.write_text(json.dumps({'appKey': 'k', 'appSecret': 's'}))
    monkeypatch.setattr(settings, 'popo_robot_file', str(robot))
    monkeypatch.setattr(settings, 'popo_card_template', '')
    monkeypatch.setattr(popo, '_token', None)
    sent = []

    def post(endpoint, body, token_value=None):
        if endpoint == '/token':
            return {'accessToken': token('123')}
        sent.append(body)
        return {}

    monkeypatch.setattr(popo, '_post', post)
    with pytest.raises(popo.PopoError, match='身份不匹配'):
        popo.send('a@corp.netease.com', title='t', body='b', footer='f', plain='p', last='l')
    assert sent == []
    monkeypatch.setattr(settings, 'popo_robot_app_id', '123')
    popo.send('a@corp.netease.com', title='t', body='b', footer='f', plain='纯文字', last='l')
    assert sent == [{'receiver': 'a@corp.netease.com', 'msgType': 'text', 'message': {'content': '纯文字'}}]


def test_ticket_card_template_has_ep_button(client, popo_robot, monkeypatch):
    from app.config import settings

    monkeypatch.setattr(settings, 'popo_ticket_card_template', 'series_ticket')
    t = new_ticket(client)
    r = client.post(f"/api/tickets/{t['id']}/ep", json={'ep_number': 'Ticket-44957', 'rd_contact': 'zhangsan'})
    assert r.status_code == 200 and r.json()['notify']['ok'], r.text
    [(_, body, _)] = popo_robot.sends()
    assert body['msgType'] == 'card' and body['message']['templateUuid'] == 'series_ticket'
    card = body['message']['publicVariableMap']
    assert card['url'] == 'https://overmind-project.netease.com/v2/my_workbench/ticketdetail/Ticket-44957'
    assert card['linkText'] == '打开 EP 工单 Ticket-44957'
    assert set(card) == {'title', 'body', 'result', 'url', 'linkText'} and '工作台工单' not in card['result']
    assert 'Ticket-44957' in body['message']['options']['compatibleMessage']


def test_rd_card_free_form_body_takes_first_labelled_part():
    from types import SimpleNamespace
    from app.tickets import views

    body = '问题：\n客户提问一直报会话被占用。\n前端还弹出调用栈。\n\n影响版本：\nV10.2 起\n\n复现：\n1. 禁用脚本'
    ticket = SimpleNamespace(body=body, kind='rd_support', ep_number='Ticket-46236', product='知数', module='智能问答',
                             customer='平安产险', customer_version='lts10.3', priority='P2', title='【平安产险】会话锁')
    card = views.rd_card(ticket, SimpleNamespace(name='易永洁'))
    assert '**问题**：客户提问一直报会话被占用。 前端还弹出调用栈。' in card['body']
    assert '影响版本' not in card['body'] and '问题：问题' not in card['body'].replace('*', '')
    plain = SimpleNamespace(**{**ticket.__dict__, 'body': '客户说报表打不开'})
    assert '**问题**：客户说报表打不开' in views.rd_card(plain, SimpleNamespace(name='易永洁'))['body']
