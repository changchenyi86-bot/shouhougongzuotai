"""钉钉官方命令行的薄封装；不记录消息正文。"""
import json
import logging
import os
import subprocess
from datetime import datetime, timedelta, timezone

from app.config import settings

log = logging.getLogger(__name__)
BEIJING = timezone(timedelta(hours=8))


def pick(obj, *keys):
    if not isinstance(obj, dict):
        return None
    for key in keys:
        if key in obj and obj[key] is not None:
            return obj[key]
    return None


def items(obj, *names):
    if isinstance(obj, list):
        return obj
    if not isinstance(obj, dict):
        return []
    for name in (*names, 'items', 'messages', 'groups', 'members', 'list'):
        value = obj.get(name)
        if isinstance(value, list):
            return value
    for name in ('data', 'result'):
        value = obj.get(name)
        if isinstance(value, (dict, list)):
            result = items(value, *names)
            if result:
                return result
    return []


def field(obj, *keys):
    result = pick(obj, *keys)
    if result is not None:
        return result
    if isinstance(obj, dict):
        for k in ('data', 'result'):
            result = field(obj.get(k), *keys)
            if result is not None:
                return result
    return None


def parse_json(text):
    decoder = json.JSONDecoder()
    for i, char in enumerate(text or ''):
        if char in '{[':
            try:
                return decoder.raw_decode(text[i:])[0]
            except ValueError:
                continue
    return None


def first(obj, *keys):
    """取第一个有内容的值（空字符串也跳过）。"""
    for key in keys:
        value = pick(obj, key)
        if value not in (None, ''):
            return value
    return None


def group_external(x):
    """外部群：有明确标记用标记；1.0.70 群列表只有 type（NORMAL_GROUP / INTERNAL_GROUP / OLD_EXTERNAL_GROUP / UNKNOWN_TYPE），
    普通群里常有客户，只有内部群算内部。"""
    value = pick(x, 'isExternal', 'is_external', 'external')
    if value is not None:
        return truth(value)
    kind = pick(x, 'type', 'groupType', 'group_type')
    if kind is None:
        return None
    return 'INTERNAL' not in str(kind).upper()


def truth(value):
    if isinstance(value, str):
        return value.strip().lower() in ('true', '1', 'yes', 'external')
    return bool(value)


def timestamp(value):
    if isinstance(value, datetime):
        return value.replace(tzinfo=BEIJING) if value.tzinfo is None else value
    if value is None:
        return None
    try:
        n = float(value)
        return datetime.fromtimestamp(n / 1000 if abs(n) > 1e11 else n, timezone.utc)
    except (ValueError, TypeError, OverflowError, OSError):
        try:
            return timestamp(datetime.fromisoformat(str(value).replace('Z', '+00:00')))
        except ValueError:
            return None


class DwsError(Exception):
    def __init__(self, message, code=None, auth=False, hint=None, action_url=None, suspect=False):
        self.code, self.message, self.auth, self.hint, self.action_url = code, message, auth, hint, action_url
        # 报错里只是带 auth、token 这类字样，不能断定登录失效，调用方要再查一次登录状态
        self.suspect = suspect
        super().__init__(message)


def _login_state(value):
    """登录状态字段认得出才给 True/False，认不出给 None，免得把「看不懂」当成「没登录」。"""
    if value is None or isinstance(value, bool):
        return value
    text = str(value).strip().lower()
    if text in ('true', '1', 'yes', 'logged_in', 'loggedin', 'authenticated', 'success'):
        return True
    if text in ('false', '0', 'no', 'logged_out', 'not_logged_in', 'unauthenticated', 'expired'):
        return False
    return None


class Dws:
    def __init__(self, runner=None):
        self.runner = runner or subprocess.run

    def command(self, args):
        return [settings.dingtalk_dws_bin, *(['--profile', settings.dingtalk_profile] if settings.dingtalk_profile else []), *args]

    def env(self):
        return {**os.environ, 'HOME': settings.dingtalk_home, 'DWS_DISABLE_KEYCHAIN': '1', 'NO_COLOR': '1'}

    def run(self, args, timeout=None, json_out=True):
        try:
            result = self.runner(self.command(args), env=self.env(), stdin=subprocess.DEVNULL, capture_output=True, text=True,
                                 timeout=timeout or settings.dingtalk_cmd_timeout)
        except subprocess.TimeoutExpired as exc:
            raise DwsError('钉钉命令超时') from exc
        except OSError as exc:
            raise DwsError(f'无法运行钉钉命令：{exc}') from exc
        stdout, stderr = result.stdout or '', result.stderr or ''
        if result.returncode:
            obj = parse_json(stdout) or parse_json(stderr) or {}
            error = obj.get('error') if isinstance(obj, dict) else None
            reason = pick(error, 'message', 'friendly_hint') if isinstance(error, dict) else error
            hint = field(obj, 'friendly_hint', 'hint')
            reason = reason or field(obj, 'message') or hint or '\n'.join(stderr.splitlines()[-3:]) or '未知错误'
            # 退出码 2 是 dws 约定的登录问题；其余报错带登录类字样的只算疑似
            auth = result.returncode == 2
            suspect = not auth and any(x in (stdout + stderr).lower() for x in ('auth', 'login', 'token', '登录', '认证'))
            raise DwsError(('钉钉账号登录失效' if auth else '钉钉命令执行失败') + f'：{reason}', result.returncode, auth, hint,
                           field(obj, 'action_url', 'actionUrl'), suspect)
        if not json_out:
            return stdout
        obj = parse_json(stdout)
        if obj is None:
            raise DwsError('钉钉命令返回的数据无法解析')
        return obj

    def auth_status(self):
        obj = self.run(['auth', 'status', '--format', 'json'])
        state = _login_state(field(obj, 'logged_in', 'loggedIn', 'authenticated', 'isLoggedIn'))
        if state is None:
            state = _login_state(field(obj, 'status'))
        return {'logged_in': state, 'user_name': field(obj, 'user_name', 'userName', 'name', 'nick'),
                'user_id': field(obj, 'user_id', 'userId'), 'open_dingtalk_id': field(obj, 'open_dingtalk_id', 'openDingTalkId'),
                'corp_name': field(obj, 'corp_name', 'corpName'), 'corp_id': field(obj, 'corp_id', 'corpId', 'orgId'),
                'expires_at': field(obj, 'expires_at', 'expiresAt')}

    def self_profile(self):
        """本账号的 openDingTalkId（auth status 里没有）。只取几个编号和名字，手机号等其他字段不碰。"""
        obj = self.run(['contact', 'user', 'get-self', '--format', 'json'])
        rows = items(obj, 'result')
        row = rows[0] if rows and isinstance(rows[0], dict) else obj
        emp = pick(row, 'orgEmployeeModel', 'org_employee_model') or row
        return {'open_dingtalk_id': field(emp, 'openDingTalkId', 'open_dingtalk_id'), 'user_id': field(emp, 'userId', 'user_id'),
                'user_name': field(emp, 'orgUserName', 'userName', 'name'), 'corp_id': field(emp, 'corpId', 'corp_id'),
                'corp_name': field(emp, 'orgName', 'corpName')}

    def identity(self):
        """登录状态 + 本账号编号。查编号失败不影响登录状态。"""
        info = self.auth_status()
        if info.get('logged_in') and not info.get('open_dingtalk_id'):
            try:
                me = self.self_profile()
            except DwsError as exc:
                log.warning('查钉钉本账号编号失败：%s', exc)
            else:
                info = {**info, **{k: v for k, v in me.items() if v and not info.get(k)}}
        return info

    def my_groups(self):
        return [dict(cid=pick(x, 'openConversationId', 'open_conversation_id', 'conversation_id', 'conversationId', 'cid'),
                     name=pick(x, 'title', 'name'), member_count=pick(x, 'memberCount', 'member_count'), external=group_external(x))
                for x in items(self.run(['chat', '+my-groups', '--page-all', '--format', 'json']), 'groups') if isinstance(x, dict)]

    def members(self, cid):
        # 1.0.70 实测：成员在 users 里；有的群带 openDingtalkId（t 小写，@ 要用这种），有的群只有 memberDingtalkId（不能 @）。
        # 名字有 memberGroupNick / memberNick / nick / name，没有企业编号
        rows = items(self.run(['chat', '+chat-members-list', '--conversation-id', cid, '--format', 'json']), 'members', 'users')
        out = {}
        for x in rows:
            if not isinstance(x, dict):
                continue
            open_id = pick(x, 'openDingtalkId', 'openDingTalkId', 'open_dingtalk_id')
            key = open_id or pick(x, 'memberDingtalkId', 'member_dingtalk_id', 'id')
            if key:
                out[str(key)] = {'name': first(x, 'groupNick', 'group_nick', 'memberGroupNick', 'memberNick', 'nick', 'name'),
                                 'corp_id': pick(x, 'corpId', 'corp_id', 'orgId', 'org_id'),
                                 'external': pick(x, 'isExternal', 'is_external', 'external'), 'open': bool(open_id)}
        return out

    def list_messages(self, cid, since, limit=100, state=None):
        """从 since 往后拉群消息。传了 state（dict）就在拉完后写上 complete：是不是一直拉到了最新
        （没有 hasMore 了）；没拉全时 last 是拿到的最后一条的时间，找撤回只能判到这里为止。

        撤回了的消息列表里直接没有，还照样占一页的名额（12-07 实测：要 5 条只给 3 条），所以一页不满不代表到头了，只看 hasMore。
        """
        current = timestamp(since)
        complete, last = False, None
        for _ in range(20):
            obj = self.run(['chat', 'message', 'list', '--group', cid, '--time', current.astimezone(BEIJING).strftime('%Y-%m-%d %H:%M:%S'),
                            '--direction', 'newer', '--limit', str(limit), '--format', 'json'])
            rows = items(obj, 'messages')
            rows = sorted((x for x in rows if isinstance(x, dict)), key=lambda x: timestamp(pick(x, 'createTime', 'create_time')) or current)
            yield from rows
            if rows:
                last = timestamp(pick(rows[-1], 'createTime', 'create_time')) or last
            if not truth(field(obj, 'hasMore', 'has_more')):
                complete = True
                break
            if not rows:
                break
            nxt = timestamp(pick(rows[-1], 'createTime', 'create_time'))
            if not nxt or nxt <= current:
                break
            current = nxt
        if state is not None:
            state.update(complete=complete, last=last)

    def send_text(self, cid, text, at_ids, key):
        args = ['chat', 'message', 'send', '--conversation-id', cid, '--content', text, '--idempotency-key', key, '--ai-tag=false']
        if at_ids:
            args += ['--at-open-dingtalk-ids', ','.join(at_ids)]
        return field(self.run(args + ['--format', 'json']), 'openTaskId', 'open_task_id')

    def reply_text(self, cid, ref_msg_id, ref_sender, text, at_ids, key):
        """引用回复群里的一条消息（钉钉里显示成引用）。正文按纯文本发，不是 Markdown。

        返回 (openTaskId, openMessageId)：有的版本直接给消息编号，有的只给任务编号，要再查发送状态。
        """
        args = ['chat', 'message', 'reply', '--group', cid, '--ref-msg-id', ref_msg_id, '--ref-sender', ref_sender,
                '--content', text, '--uuid', key, '--ai-tag=false']
        if at_ids:
            args += ['--at-open-dingtalk-ids', ','.join(at_ids)]
        obj = self.run(args + ['--format', 'json'])
        return (field(obj, 'openTaskId', 'open_task_id'),
                field(obj, 'openMessageId', 'open_message_id', 'messageId', 'message_id', 'openMsgId'))

    def send_file(self, cid, path, key):
        # dws 先把文件传到钉钉的会话文件空间再发，大文件要多给时间：至少 2 分钟，每 MB 再加 3 秒（100MB 约 7 分钟）。
        # 和 send_queue._upload_allowance 配合：发送中的期限按附件大小放宽，不会传到一半被标成结果未知
        try:
            size = os.path.getsize(path)
        except OSError:
            size = 0
        timeout = 120 + 3 * size // (1024 * 1024)
        return field(self.run(['chat', 'message', 'send', '--conversation-id', cid, '--msg-type', 'file', '--file', str(path),
                               '--idempotency-key', key, '--ai-tag=false', '--timeout', str(timeout), '--format', 'json'],
                              timeout=timeout), 'openTaskId', 'open_task_id')

    def send_status(self, task_id):
        obj = self.run(['chat', 'message', 'query-send-status', '--open-task-id', task_id, '--format', 'json'])
        status = str(field(obj, 'sendStatus', 'send_status', 'status') or '').upper()
        return {'status': 'sent' if status in ('SUCCESS', 'SENT') else 'failed' if status in ('FAILED', 'FAIL', 'ERROR') else 'pending',
                'message_id': field(obj, 'openMessageId', 'open_message_id', 'message_id'),
                'conversation_id': field(obj, 'openConversationId', 'open_conversation_id', 'conversation_id'),
                'error': field(obj, 'reason', 'errorMsg', 'error_msg')}

    def edit_text(self, cid, message_id, text, at_ids):
        """直接改本账号发出的一条文字消息（Markdown），群里原消息就地改掉，不是撤回重发。"""
        args = ['chat', 'message', 'edit', '--conversation-id', cid, '--message-id', message_id, '--text', text]
        if at_ids:
            args += ['--at-open-dingtalk-ids', ','.join(at_ids)]
        return self.run(args + ['--format', 'json'])

    def recall(self, cid, message_id):
        return self.run(['chat', 'message', 'recall', '--conversation-id', cid, '--msg-id', message_id, '--format', 'json'])

    def download(self, cid, message_id, media_id, out_path):
        return self.run(['chat', 'message', 'download-media', '--type', 'mediaId', '--resource-id', media_id, '--message-id', message_id,
                         '--open-conversation-id', cid, '--output', str(out_path)], timeout=120, json_out=False)

    def download_file(self, file_id, out_path):
        """群里发的文件存在钉盘，消息里给的 fileId 就是钉盘 dentryUuid。"""
        return self.run(['drive', 'download', '--node', file_id, '--output', str(out_path)], timeout=300, json_out=False)

    def grant_cross_org(self):
        try:
            # 不加 --yes 会要求交互确认，服务器上没法确认（12-02 实测）
            self.run(['chat', 'data-auth', 'cross-org', '--all', '--grant-type', 'permanent', '--yes', '--format', 'json'])
        except DwsError as exc:
            log.warning('钉钉跨组织授权失败：%s', exc)


client = Dws()
