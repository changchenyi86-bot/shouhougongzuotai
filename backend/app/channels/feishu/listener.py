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


def status():
    return {'enabled': bool(settings.feishu_app_id), **_state}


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
