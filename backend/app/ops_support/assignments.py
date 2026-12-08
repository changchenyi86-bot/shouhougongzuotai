"""Read current support assignments from the operations task table."""
import datetime as dt
import json
import re
from pathlib import Path

PRODUCT_TEAM={'有数BI':'bi','知数':'bi','指标平台':'bi','数开平台':'platform','NDH':'platform'}
NON_CUSTOMERS={'内部值班','SAAS_163售后','订阅用户合集','DEMO'}

class AssignmentError(Exception):
    pass

def products(raw):
    """任务表的产品可能一条写几个（「有数BI,指标平台」，12-08 华信咨询），拆开逐个算。"""
    return [p.strip() for p in re.split(r'[,，、;；/]+', str(raw or '')) if p.strip()]

def normalize(rows):
    result=set(); invalid=0
    for row in rows:
        name=str(row.get('customer_name') or '').strip()
        owner=str(row.get('assignee') or '').strip()
        teams={PRODUCT_TEAM[p] for p in products(row.get('product_type')) if p in PRODUCT_TEAM}
        if name in NON_CUSTOMERS: continue
        if not name or not owner or not teams:
            invalid+=1
            continue
        if owner=='易永洁': continue
        result.update((team,owner,name) for team in teams)
    if not result: raise AssignmentError('未读取到可用的技术支持任务。')
    return [{'team':team,'owner':owner,'customer':name} for team,owner,name in sorted(result)],invalid

def _read(connection_path, sql, params=()):
    """在只读事务里查一条固定的语句；连接配置必须是只读的 ops_portal_prod。"""
    import pymysql
    path=Path(connection_path) if connection_path else None
    if not path or not path.is_file() or path.stat().st_mode & 0o077:
        raise AssignmentError('任务数据连接未配置。')
    try:
        cfg=json.loads(path.read_text())
        if cfg.get('type')!='mysql' or cfg.get('readOnly') is not True or cfg.get('database')!='ops_portal_prod':
            raise AssignmentError('任务数据连接配置不符合只读要求。')
        conn=pymysql.connect(host=cfg['host'],port=int(cfg.get('port',3306)),user=cfg['username'],password=cfg['password'],database='ops_portal_prod',charset='utf8mb4',cursorclass=pymysql.cursors.DictCursor,connect_timeout=10,read_timeout=20,autocommit=False)
        try:
            with conn.cursor() as cur:
                cur.execute('SET SESSION TRANSACTION READ ONLY')
                cur.execute('START TRANSACTION READ ONLY')
                cur.execute(sql,params)
                return cur.fetchall()
        finally:
            conn.rollback();conn.close()
    except (KeyError,ValueError,TypeError,OSError,pymysql.MySQLError):
        raise AssignmentError('任务数据读取失败，请检查只读连接和任务表权限。') from None

def fetch(connection_path):
    # 产品按 products() 拆开后再筛，一条写了几个产品的任务也算上
    rows=_read(connection_path,"SELECT customer_name,assignee,product_type FROM ops_tasks WHERE status=%s AND category=%s AND customer_stage=%s AND task_role=%s",('in_progress','customer_service','非售前','技术支持'))
    rows=[r for r in rows if any(p in PRODUCT_TEAM for p in products(r.get('product_type')))]
    assignments,invalid=normalize(rows)
    return {'queriedAt':dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec='seconds'),'assignments':assignments,'invalidRows':invalid}

OPS_PRODUCTS={'数开平台':'platform','NDH':'platform'}

def fetch_ops(connection_path):
    """进行中的中台运维任务：[{'owner': 运维, 'customer': 客户}]。"""
    rows=_read(connection_path,"SELECT customer_name,assignee,product_type FROM ops_tasks WHERE status=%s AND category=%s AND customer_stage=%s AND task_role=%s",('in_progress','customer_service','非售前','运维'))
    out=set()
    for row in rows:
        name=str(row.get('customer_name') or '').strip(); owner=str(row.get('assignee') or '').strip()
        if name and owner and name not in NON_CUSTOMERS and any(p in OPS_PRODUCTS for p in products(row.get('product_type'))):
            out.add((owner,name))
    return [{'owner':o,'customer':c} for o,c in sorted(out)]

def fetch_group_customers(connection_path):
    """任务表的群对照：企业微信群 id → 客户名（和任务里的客户名同一套叫法）。"""
    rows=_read(connection_path,"SELECT chat_id,customer_name FROM wecom_customer_groups")
    out={}
    for row in rows:
        chat=str(row.get('chat_id') or '').strip(); name=str(row.get('customer_name') or '').strip()
        if chat and name: out.setdefault(chat,set()).add(name)
    return out
