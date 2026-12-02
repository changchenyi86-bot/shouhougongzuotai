import asyncio
import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from app.config import settings

log = logging.getLogger(__name__)
_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix='feishu-event')
_thread = None
_ws = None
_loop = None
_stopping = False
# connected / last_error 是长连接的；poll_ok / poll_error 是最近一轮轮询的。
_state = {'connected': False, 'bot_name': None, 'bot_open_id': None, 'tenant_key': None,
          'last_event_at': None, 'last_error': None, 'since': None, 'poll_ok': None, 'poll_error': None}
EVENTS = ('im.message.receive_v1', 'im.message.recalled_v1', 'im.chat.member.bot.added_v1',
          'im.chat.member.bot.deleted_v1', 'im.chat.updated_v1', 'im.chat.disbanded_v1',
          'im.chat.member.user.added_v1', 'im.chat.member.user.deleted_v1')


_bots = {}  # app_id -> {'open_id', 'name', 'error'}：主应用以外的机器人身份（主应用在 _state 里）


def bot(app_id=None):
    """机器人身份 {'open_id', 'name'}，按应用缓存，第一次用时向飞书查；查不到返回带 error 的 dict。"""
    from app.channels.feishu.client import apps, get_client
    configured = apps()
    if not configured:
        return {}
    primary = configured[0][0]
    app_id = app_id or primary
    if app_id == primary and _state.get('bot_open_id'):
        return {'open_id': _state['bot_open_id'], 'name': _state['bot_name'], 'error': None}
    cached = _bots.get(app_id)
    if cached and cached.get('open_id'):
        return cached
    client = get_client(app_id)
    if client is None:
        return {}
    try:
        data = client.bot_info()
        info = {'open_id': data.get('open_id'), 'name': data.get('app_name'), 'error': None}
    except Exception as exc:
        info = {'open_id': None, 'name': None, 'error': str(exc)}
    _bots[app_id] = info
    if app_id == primary and info['open_id']:
        _state['bot_open_id'], _state['bot_name'] = info['open_id'], info['name']
    return info


def bot_name(app_id=None):
    """只看缓存，不联网（列表接口里每条都要用）。"""
    from app.channels.feishu.client import apps
    configured = apps()
    if not configured:
        return None
    if (app_id or configured[0][0]) == configured[0][0]:
        return _state.get('bot_name')
    return (_bots.get(app_id) or {}).get('name')


def status():
    """给页面看的状态，只读缓存。connected：长连接连着（有走长连接的机器人时）且最近一轮轮询成功（有轮询的机器人时）。"""
    from app.channels.feishu.client import apps, listen_app
    configured = apps()
    listen = listen_app()
    bots = []
    for index, (app_id, _) in enumerate(configured):
        info = ({'open_id': _state.get('bot_open_id'), 'name': _state.get('bot_name'), 'error': None}
                if index == 0 and _state.get('bot_open_id') else _bots.get(app_id) or {})
        bots.append({'app_id': app_id, 'name': info.get('name'), 'ready': bool(info.get('open_id')), 'error': info.get('error'),
                     'mode': 'listen' if app_id == listen else 'poll'})
    names = '、'.join(b['name'] for b in bots if b['name']) or None
    polled = [b for b in bots if b['mode'] == 'poll']
    connected = bool(configured) and (bool(_state['connected']) if listen else True) and (bool(_state['poll_ok']) if polled else True)
    ready = connected and all(b['ready'] for b in bots)
    detail = (_state['last_error'] or _state['poll_error']
              or next((f"{b['name'] or b['app_id']}：{b['error']}" for b in bots if b['error']), None))
    mode = 'poll' if not listen else 'listen' if not polled else 'mixed'
    if mode == 'poll':
        note = '和七鱼并行：每十几秒读一次群消息'
    elif mode == 'listen':
        note = '实时收消息'
    else:
        live = next((b['name'] or b['app_id'] for b in bots if b['mode'] == 'listen'), listen)
        note = f"{live}实时收消息；{'、'.join(b['name'] or b['app_id'] for b in polled)}和七鱼并行，每十几秒读一次"
    return {**_state, 'connected': connected, 'enabled': bool(configured), 'mode': mode, 'mode_note': note,
            'bots': bots, 'bot_names': names, 'ready': ready, 'detail': detail}


def _process(kind, event, app_id):
    try:
        from app.channels.feishu.sync import handle_event
        handle_event(kind, event, app_id)
    except Exception:
        log.exception('处理飞书事件失败 type=%s', kind)


def _dispatch(kind, obj, app_id):
    header = obj.header
    safe_header = {key: value for key, value in vars(header).items() if key != 'token'} if header else {}
    event = {'header': safe_header, 'event': obj.event}
    _state['tenant_key'] = safe_header.get('tenant_key') or _state['tenant_key']
    _state['last_event_at'] = datetime.now(timezone.utc)
    _executor.submit(_process, kind, event, app_id)


def _run(app_id, app_secret):
    global _ws, _loop
    try:
        import lark_oapi as lark
        import lark_oapi.ws.client as wsc
        _loop = asyncio.new_event_loop()
        wsc.loop = _loop
        asyncio.set_event_loop(_loop)
        bot(app_id)
        builder = lark.EventDispatcherHandler.builder('', '')
        for kind in EVENTS:
            builder.register_p2_customized_event(kind, lambda obj, k=kind: _dispatch(k, obj, app_id))
        _ws = lark.ws.Client(app_id, app_secret, event_handler=builder.build(),
                             domain=settings.feishu_domain, auto_reconnect=True)
        _ws.on_reconnecting = lambda: _state.update(connected=False)
        _ws.on_reconnected = lambda: _state.update(connected=True, last_error=None)
        # SDK 首次连接没有回调，包装连接方法以准确记录首次成功。
        connect = _ws._connect
        async def connected():
            await connect()
            if _ws._conn is not None:
                _state.update(connected=True, last_error=None)
        _ws._connect = connected
        _ws.start()
    except Exception as exc:
        if not _stopping:
            _state.update(connected=False, last_error=str(exc))
            log.warning('飞书长连接启动失败: %s', exc)


def start():
    """只给 listen_app() 那一个机器人开长连接（飞书 SDK 一个进程只能开一条）；其余机器人由 main 里的轮询收消息。"""
    global _thread, _stopping
    from app.channels.feishu.client import apps, listen_app
    app_id = listen_app()
    if not app_id or (_thread and _thread.is_alive()):
        return
    secret = dict(apps())[app_id]
    _stopping = False
    _state.update(since=datetime.now(timezone.utc), connected=False, last_error=None)
    _thread = threading.Thread(target=_run, args=(app_id, secret), name='feishu-listener', daemon=True)
    _thread.start()


def stop():
    global _stopping
    _stopping = True
    _state['connected'] = False
    if _loop and _loop.is_running() and _ws:
        _ws._auto_reconnect = False
        async def disconnect():
            try:
                await _ws._disconnect()
            finally:
                _loop.stop()
        asyncio.run_coroutine_threadsafe(disconnect(), _loop)
