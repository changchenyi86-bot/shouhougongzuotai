"""Read current support assignments from the operations task table."""
import datetime as dt
import json
from pathlib import Path

PRODUCT_TEAM={'有数BI':'bi','知数':'bi','指标平台':'bi','数开平台':'platform','NDH':'platform'}
NON_CUSTOMERS={'内部值班','SAAS_163售后','订阅用户合集','DEMO'}

class AssignmentError(Exception):
    pass

def normalize(rows):
    result=set(); invalid=0
    for row in rows:
        name=str(row.get('customer_name') or '').strip()
        owner=str(row.get('assignee') or '').strip()
        team=PRODUCT_TEAM.get(row.get('product_type'))
        if name in NON_CUSTOMERS: continue
        if not name or not owner or not team:
            invalid+=1
            continue
        if owner=='易永洁': continue
        result.add((team,owner,name))
    if not result: raise AssignmentError('未读取到可用的技术支持任务。')
    return [{'team':team,'owner':owner,'customer':name} for team,owner,name in sorted(result)],invalid

def fetch(connection_path):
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
                cur.execute("SELECT customer_name,assignee,product_type FROM ops_tasks WHERE status=%s AND category=%s AND customer_stage=%s AND task_role=%s AND product_type IN (%s,%s,%s,%s,%s)",('in_progress','customer_service','非售前','技术支持',*PRODUCT_TEAM))
                rows=cur.fetchall()
        finally:
            conn.rollback();conn.close()
        assignments,invalid=normalize(rows)
        return {'queriedAt':dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec='seconds'),'assignments':assignments,'invalidRows':invalid}
    except (KeyError,ValueError,TypeError,OSError,pymysql.MySQLError):
        raise AssignmentError('任务数据读取失败，请检查只读连接和任务表权限。') from None
