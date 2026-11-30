"""Refresh the repurchase dashboard from the current database, read-only."""
import datetime as dt
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time

from app.ops_repurchase import potential, contacts

# Customers explicitly removed from the dashboard by the user, identified by stable database ID.
EXCLUDED_IDS = frozenset({19,68,81,83,99,102,145,157,159,160,168,172,204})
PLATFORM = {'NDH','实时开发','离线开发','数据治理','EasyAgent'}
BI = {'有数BI','知数'}

def pieces(value):
    return [x.strip() for x in re.split(r'[,，、;；]', str(value or '')) if x.strip()]

def convert(rows, timestamp, scope=None):
    if not rows or len(rows)>20000:
        raise ValueError('客户数据为空或数量异常。')
    ids=set(); names=set(); customers=[]
    for row in rows:
        cid=row.get('id'); name=str(row.get('simple_name') or '').strip()
        if not isinstance(cid,int) or cid in ids or not name or name in names:
            raise ValueError('客户身份或名称不唯一。')
        ids.add(cid);names.add(name)
        if scope is None and cid in EXCLUDED_IDS: continue
        if scope is not None and name not in scope['customers']: continue
        products=pieces(row.get('purchased_sku'))
        owners=pieces(row.get('responser'))
        bi_owners=[x[3:].strip() for x in owners if x.startswith('BI-')]
        bd_owners=[x[3:].strip() for x in owners if x.startswith('BD-')]
        groups=[]
        if set(products)&BI or bi_owners: groups.append('BI')
        if set(products)&PLATFORM or bd_owners: groups.append('中台')
        if not groups: groups=['归类待核']
        if scope is not None: groups=scope['customers'][name]
        bi_owners=[x for x in bi_owners if x and x not in contacts.EXCLUDED_OWNERS]
        bd_owners=[x for x in bd_owners if x and x not in contacts.EXCLUDED_OWNERS]
        details=contacts.team_contacts(row.get('contact_name'))
        def aggregate(field):
            return '；'.join(dict.fromkeys(part for detail in details for part in detail[field].split('；') if part))
        customers.append({'customer':name,'product':'、'.join(products),'support':'、'.join(dict.fromkeys(bi_owners)),
            'sales':str(row.get('sale_name') or '').strip(),'contact':aggregate('contact'),'method':aggregate('method'),
            'contactDetails':details,'note':'','groups':groups,'platformSupport':'、'.join(dict.fromkeys(bd_owners)),
            'groupProducts':products,'productSource':str(row.get('purchased_source') or '')})
    if not customers: raise ValueError('有效客户清单为空。')
    if scope is not None and {c['customer'] for c in customers} != set(scope['customers']):
        raise ValueError('清单客户未能全部匹配数据库，保留上次快照。')
    customers.sort(key=lambda x:x['customer'])
    result={'syncedAt':timestamp,'source':'数据库 · 客户复购视图','productSourceTime':timestamp,
            'contactSourceTime':timestamp,'customers':customers}
    if scope is not None:
        result.update(source='POPO 2026 年客户清单及数据库',scopeReadAt=scope['readAt'],deferredCount=scope['deferredCount'])
    return result

def load_scope(path):
    data=json.loads(Path(path).read_text(encoding='utf-8'))
    customers=data.get('customers')
    if not isinstance(customers,dict) or not customers or not isinstance(data.get('readAt'),str) or not data['readAt'] or type(data.get('deferredCount')) is not int:
        raise ValueError('客户清单配置无效。')
    if any(not isinstance(k,str) or not k.strip() or not isinstance(v,list) or not v or len(v)!=len(set(v)) or any(x not in ('BI','中台') for x in v) for k,v in customers.items()):
        raise ValueError('客户清单产品线无效。')
    return data

def read_db(path, scope=None):
    conn=potential.connect(path)
    try:
        with conn.cursor() as cur:
            cur.execute('SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci')
            cur.execute('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
            cur.execute('SET SESSION TRANSACTION READ ONLY')
            cur.execute("SET SESSION time_zone = '+08:00'")
            cur.execute('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY')
            cur.execute('SELECT COUNT(*) AS n,COUNT(DISTINCT id) AS ids,COUNT(DISTINCT simple_name) AS names FROM sw_ticket.v_biz_customer_repurchase')
            count=cur.fetchone()
            if not 0<count['n']<=20000 or count['n']!=count['ids'] or count['n']!=count['names']:
                raise ValueError('客户数量或唯一性校验失败。')
            cur.execute('SELECT id,simple_name,sale_name,responser,contact_name,purchased_sku,purchased_source FROM sw_ticket.v_biz_customer_repurchase ORDER BY id')
            rows=cur.fetchall()
            if len(rows)!=count['n']: raise ValueError('客户数量核验失败。')
        return convert(rows,dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec='seconds'),scope)
    finally:
        conn.rollback();conn.close()

def atomic_json(path, value):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(prefix='.repurchase-db-',dir=path.parent)
    try:
        with os.fdopen(fd,'w',encoding='utf-8') as f:
            json.dump(value,f,ensure_ascii=False,separators=(',',':'));f.flush();os.fsync(f.fileno())
        os.replace(tmp,path)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)

def refresh(path, destination, scope_path=None):
    result=read_db(path,load_scope(scope_path)) if scope_path else read_db(path)
    atomic_json(destination,result);return result

