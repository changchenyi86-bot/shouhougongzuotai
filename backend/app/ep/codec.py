"""EP 请求编码；不访问网络或数据库。"""
import json
import secrets
from urllib.parse import urlencode, urlsplit, unquote

MAX_RESPONSE = 2 * 1024 * 1024


def validate(method, path, json_body=None, form=None, files=None):
    if method not in {"GET", "POST", "PUT", "DELETE"}:
        raise ValueError("不支持的 EP 请求方法")
    decoded = unquote(path) if isinstance(path, str) else ""
    if (not decoded.startswith('/api/') or len(path) > 512 or '\\' in decoded
            or any(x in decoded for x in ('?', '#', '\r', '\n'))
            or any(x in ('.', '..') for x in decoded.split('/'))):
        raise ValueError("EP 请求路径必须是 /api/ 下的路径")
    if json_body is not None and (form is not None or files):
        raise ValueError("JSON 和表单不能同时使用")
    if form is not None and not isinstance(form, dict):
        raise ValueError("表单必须是字典")


def encode_request(method, path, params=None, json_body=None, form=None, files=None):
    """files 中的 content 是 bytes，返回相对路径、请求体和内容类型。"""
    validate(method, path, json_body, form, files)
    url = path + (('?' + urlencode(params, doseq=True)) if params else '')
    if json_body is not None:
        return url, json.dumps(json_body, ensure_ascii=False).encode('utf-8'), 'application/json'
    if files:
        boundary = '----ep' + secrets.token_hex(16)
        chunks = []
        def quoted(value):
            return str(value).replace('\\', '\\\\').replace('"', '\\"').replace('\r', '').replace('\n', '')
        for key, value in (form or {}).items():
            for item in value if isinstance(value, list) else [value]:
                chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{quoted(key)}"\r\n\r\n{item}\r\n'.encode('utf-8'))
        for file in files:
            name, filename = quoted(file['field']), quoted(file['filename'])
            content_type = str(file.get('content_type') or 'application/octet-stream').replace('\r', '').replace('\n', '')
            chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{filename}"\r\nContent-Type: {content_type}\r\n\r\n'.encode('utf-8') + file['content'] + b'\r\n')
        chunks.append(f'--{boundary}--\r\n'.encode())
        return url, b''.join(chunks), f'multipart/form-data; boundary={boundary}'
    if form is not None:
        return url, urlencode(form, doseq=True).encode('utf-8'), 'application/x-www-form-urlencoded'
    return url, None, None


def pack_response(data, content_type):
    import base64
    truncated = len(data) > MAX_RESPONSE
    data = data[:MAX_RESPONSE]
    media = (content_type or '').split(';', 1)[0].lower()
    textual = media.startswith('text/') or any(x in media for x in ('json', 'xml', 'javascript', 'form'))
    if textual:
        try:
            return data.decode('utf-8'), False, truncated
        except UnicodeDecodeError:
            pass
    return base64.b64encode(data).decode('ascii'), True, truncated


_USER_KEYS = ('id', 'email', 'realname', 'nick')


def _scrub(value):
    # EP 的员工对象（模块默认负责人、工单的负责人/报告人、状态记录里的操作人等，可能嵌在任意层）带密码、手机号，只留身份字段
    if isinstance(value, list):
        return [_scrub(v) for v in value]
    if not isinstance(value, dict):
        return value
    if 'password' in value or 'mobile' in value:
        return {k: value.get(k) for k in _USER_KEYS if k in value}
    return {k: _scrub(v) for k, v in value.items()}


def sanitize_response(path, raw):
    """EP 返回写进 EP 队列前，去掉所有员工对象里的敏感字段；不是 JSON 的原样保留（如附件下载）。"""
    try:
        data = json.loads(raw)
    except (ValueError, TypeError):
        return raw
    if not isinstance(data, (dict, list)):
        return raw
    return json.dumps(_scrub(data), ensure_ascii=False).encode('utf-8')
