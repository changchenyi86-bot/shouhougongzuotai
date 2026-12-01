"""EP 目录：只缓存提单需要的字段，不保存用户对象。"""
import re
import time

from app.ep import client


class EpApiError(Exception):
    def __init__(self, code, msg):
        self.code, self.msg = code, client.safe(msg)
        super().__init__(self.msg)


def call(method, path, **kwargs):
    data = client.request(method, path, **kwargs).json()
    if str(data.get('code')) != '200':  # 上传接口的 code 是字符串
        raise EpApiError(data.get('code'), data.get('msg') or 'EP 请求失败')
    return data.get('result')


_cache = {}


def _cached(key, load, refresh):
    item = _cache.get(key)
    if not refresh and item and time.monotonic() - item[0] < 600:
        return item[1]
    value = load()
    _cache[key] = (time.monotonic(), value)
    return value


def modules(sp, email, refresh=False):
    def load():
        rows = call('POST', '/api/module/list', email=email, json={'subProductId': sp}, purpose='查询工单模块') or []
        result = []
        for row in rows:
            module, user = row.get('productModule') or {}, row.get('ticketResponseUser') or {}
            result.append({'id': module.get('id'), 'name': module.get('name'),
                           'default_handler_email': user.get('email'),
                           'default_handler_name': user.get('realname') or user.get('nick')})
        return result
    return _cached(('modules', sp, email), load, refresh)


def ticket_fields(sp, email, refresh=False):
    def load():
        rows = call('GET', '/api/subproduct/customfield/list4Ticket', email=email,
                    params={'subProductId': sp}, purpose='查询工单字段') or []
        found = {}
        for row in rows:
            key, name = str(row.get('fieldkey') or '').lower(), row.get('name') or ''
            field = {'id': row.get('id'), 'fieldkey': key, 'type': row.get('type')}
            if key == 'description' or name == '描述':
                found['description'] = field
            elif name == '客户':
                field['options'] = [{'id': v.get('id'), 'label': v.get('customlabel') or v.get('customvalue') or ''}
                                    for v in row.get('productCustomFieldValueVOList') or []]
                found['customer'] = field
            elif key == 'findversionid' or name == '发现版本':
                field['mode'] = 'select' if key == 'findversionid' or row.get('type') != 1 else 'text'
                found['version'] = field
        if not found.get('description') or not found.get('customer'):
            raise EpApiError(None, 'EP 缺少描述或客户字段')
        return found
    return _cached(('fields', sp, email), load, refresh)


def customers(sp, q, email, refresh=False):
    options = ticket_fields(sp, email, refresh)['customer']['options']
    query = (q or '').strip()
    def compact(value):
        return re.sub(r'股份|有限公司|集团|中国|\s+', '', value).lower()
    needle = compact(query)
    def rank(item):
        label = item['label']
        if label == query:
            return 0
        if query.lower() in label.lower():
            return 1
        if needle and needle in compact(label):
            return 2
        return 3
    return sorted((x for x in options if rank(x) < 3), key=rank)[:20]


def versions(sp, refresh=False):
    def load():
        rows = call('GET', '/api/noAuth/version/list', params={'subProductId': sp}, purpose='查询发现版本') or []
        return [{'id': v.get('id'), 'name': v.get('name'), 'state': v.get('state')} for v in rows]
    return _cached(('versions', sp), load, refresh)
