"""Read the imported maintenance baseline and manage separate user annotations."""
import datetime as dt
from app.ops_repurchase import potential

class ChurnError(Exception): pass
class ChurnConflict(ChurnError): pass

def active_task_matches(tasks, today):
    """A task ending today remains eligible until the end of that day (UTC+8)."""
    products = {'有数BI':'BI','知数':'BI','指标平台':'BI','数开平台':'平台','NDH':'平台'}
    matches = {}
    for task in tasks:
        due = task.get('due_at')
        if isinstance(due, dt.datetime): due = due.date()
        if not isinstance(due, dt.date) or due < today:
            continue
        key = (str(task['customer_name'] or '').strip(), products[task['product_type']])
        if key[0]: matches.setdefault(key, set()).add(str(task['assignee'] or '').strip())
    return matches

def read(path):
    import pymysql
    conn = potential.connect(path)
    try:
        with conn.cursor() as cur:
            cur.execute('SET SESSION TRANSACTION READ ONLY')
            cur.execute('START TRANSACTION READ ONLY')
            cur.execute('''SELECT b.source_row,b.industry,b.customer,b.product,b.stage,b.annual_income,
                                  c.status AS status,COALESCE(c.remark,'') AS remark,COALESCE(c.version,0) AS version,
                                  h.loss_years,(e.source_row IS NOT NULL) AS historical_exception,
                                  (x.source_row IS NOT NULL) AS excluded
                           FROM sw_ticket.dashboard_maintenance_baseline b
                           LEFT JOIN sw_ticket.dashboard_maintenance_churn c ON c.source_row=b.source_row
                           LEFT JOIN (SELECT source_row,GROUP_CONCAT(loss_year ORDER BY loss_year) AS loss_years
                                      FROM sw_ticket.dashboard_maintenance_prior_loss GROUP BY source_row) h
                             ON h.source_row=b.source_row
                           LEFT JOIN sw_ticket.dashboard_maintenance_prior_loss_exception e ON e.source_row=b.source_row
                           LEFT JOIN sw_ticket.dashboard_maintenance_exclusion x ON x.source_row=b.source_row
                           ORDER BY b.source_row''')
            rows = cur.fetchall()
            cur.execute("""SELECT customer_name,product_type,assignee,due_at FROM ops_portal_prod.ops_tasks
                           WHERE status='in_progress' AND category='customer_service'
                             AND customer_stage='非售前' AND task_role='技术支持'
                             AND product_type IN ('有数BI','知数','指标平台','数开平台','NDH')""")
            tasks = cur.fetchall()
        if len(rows) != 275:
            raise ChurnError('维保收入清单不完整，请联系管理员检查。')
        now = dt.datetime.now(dt.timezone(dt.timedelta(hours=8)))
        matches = active_task_matches(tasks, now.date())
        return {'rows': [{'id': r['source_row'], 'industry': r['industry'], 'customer': r['customer'],
                          'product': r['product'], 'stage': r['stage'], 'income': str(r['annual_income']),
                          'status': r['status'] or ('retained' if (r['customer'].strip(),r['product']) in matches else 'pending'),
                          'manual': r['status'] is not None, 'remark': r['remark'], 'version': r['version'],
                          'priorLossYears': [int(y) for y in (r['loss_years'] or '').split(',') if y],
                          'includePriorLoss': bool(r['historical_exception']),
                          'taskMatched': (r['customer'].strip(), r['product']) in matches,
                          'owners': sorted(o for o in matches.get((r['customer'].strip(),r['product']), set()) if o)} for r in rows if not r['excluded']],
                'queriedAt': now.isoformat(timespec='seconds')}
    except pymysql.MySQLError:
        raise ChurnError('读取维保明细失败，请稍后重试。') from None
    finally:
        conn.rollback(); conn.close()

def update(path, payload):
    import pymysql
    if not isinstance(payload, dict) or set(payload) != {'id','action','value','version'}:
        raise ChurnError('标注请求格式有误。')
    row_id, action, value, version = payload['id'], payload['action'], payload['value'], payload['version']
    if (type(row_id) is not int or type(version) is not int or not 3 <= row_id <= 277 or version < 0
        or action not in ('status','remark') or not isinstance(value,str)
        or (action == 'status' and value not in ('pending','lost','retained'))
        or (action == 'remark' and len(value) > 500)):
        raise ChurnError('标注请求格式有误。')
    conn = potential.connect(path)
    try:
        with conn.cursor() as cur:
            cur.execute('SET SESSION TRANSACTION READ WRITE')
            cur.execute('START TRANSACTION')
            cur.execute('SELECT source_row FROM sw_ticket.dashboard_maintenance_baseline WHERE source_row=%s FOR UPDATE', (row_id,))
            if not cur.fetchone(): raise ChurnError('客户记录不存在，请刷新页面。')
            cur.execute('SELECT source_row FROM sw_ticket.dashboard_maintenance_exclusion WHERE source_row=%s', (row_id,))
            if cur.fetchone(): raise ChurnError('该记录已从维保统计中剔除，请刷新页面。')
            cur.execute('SELECT status,remark,version FROM sw_ticket.dashboard_maintenance_churn WHERE source_row=%s FOR UPDATE', (row_id,))
            existing = cur.fetchone()
            if (existing['version'] if existing else 0) != version:
                raise ChurnConflict('该记录已被其他人修改，请刷新后重试。')
            status = value if action == 'status' else (existing['status'] if existing else None)
            remark = value if action == 'remark' else (existing['remark'] if existing else '')
            if existing:
                cur.execute('UPDATE sw_ticket.dashboard_maintenance_churn SET status=%s,remark=%s,version=version+1 WHERE source_row=%s', (status,remark,row_id))
            else:
                cur.execute('INSERT INTO sw_ticket.dashboard_maintenance_churn (source_row,status,remark,version) VALUES (%s,%s,%s,1)', (row_id,status,remark))
        conn.commit()
        return {'id':row_id,'status':status,'remark':remark,'version':version+1}
    except pymysql.MySQLError:
        conn.rollback(); raise ChurnError('未能确认标注是否保存，请刷新后检查。') from None
    except Exception:
        conn.rollback(); raise
    finally:
        conn.close()
