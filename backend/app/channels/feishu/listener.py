import asyncio
import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from app.channels.feishu.client import get_client
from app.config import settings

log = logging.getLogger(__name__)
_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix='feishu-event')
_thread = None
_ws = None
_loop = None
_stopping = False
_state = {'connected': False, 'bot_name': None, 'bot_open_id': None, 'tenant_key': None,
          'last_event_at': None, 'last_error': None, 'since': None}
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
    """给页面看的状态，只读缓存。轮询模式下 connected 表示最近一轮轮询成功。"""
    from app.channels.feishu.client import apps
    configured = apps()
    bots = []
    for index, (app_id, _) in enumerate(configured):
        info = ({'open_id': _state.get('bot_open_id'), 'name': _state.get('bot_name'), 'error': None}
                if index == 0 and _state.get('bot_open_id') else _bots.get(app_id) or {})
        bots.append({'app_id': app_id, 'name': info.get('name'), 'ready': bool(info.get('open_id')), 'error': info.get('error')})
    names = '、'.join(b['name'] for b in bots if b['name']) or None
    ready = bool(configured and _state['connected'] and all(b['ready'] for b in bots))
    detail = _state['last_error'] or next((f"{b['name'] or b['app_id']}：{b['error']}" for b in bots if b['error']), None)
    return {**_state, 'enabled': bool(configured), 'mode': 'listen' if settings.feishu_listen else 'poll',
            'bots': bots, 'bot_names': names, 'ready': ready, 'detail': detail}


def _process(kind, event):
    try:
        from app.channels.feishu.sync import handle_event
        handle_event(kind, event)
    except Exception:
        log.exception('处理飞书事件失败 type=%s', kind)


def _dispatch(kind, obj):
    header = obj.header
    safe_header = {key: value for key, value in vars(header).items() if key != 'token'} if header else {}
    event = {'header': safe_header, 'event': obj.event}
    _state['tenant_key'] = safe_header.get('tenant_key') or _state['tenant_key']
    _state['last_event_at'] = datetime.now(timezone.utc)
    _executor.submit(_process, kind, event)


def _run():
    global _ws, _loop
    try:
        import lark_oapi as lark
        import lark_oapi.ws.client as wsc
        _loop = asyncio.new_event_loop()
        wsc.loop = _loop
        asyncio.set_event_loop(_loop)
        client = get_client()
        info = client.bot_info() if client else {}
        _state['bot_name'], _state['bot_open_id'] = info.get('app_name'), info.get('open_id')
        builder = lark.EventDispatcherHandler.builder('', '')
        for kind in EVENTS:
            builder.register_p2_customized_event(kind, lambda obj, k=kind: _dispatch(k, obj))
        _ws = lark.ws.Client(settings.feishu_app_id, settings.feishu_app_secret, event_handler=builder.build(),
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
    """长连接只接主应用；没开长连接时由 main 里的轮询负责收消息。"""
    global _thread, _stopping
    if not settings.feishu_app_id or not settings.feishu_listen or (_thread and _thread.is_alive()):
        return
    _stopping = False
    _state.update(since=datetime.now(timezone.utc), connected=False, last_error=None)
    _thread = threading.Thread(target=_run, name='feishu-listener', daemon=True)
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
