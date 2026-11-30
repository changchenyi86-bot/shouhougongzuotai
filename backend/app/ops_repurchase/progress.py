"""Shared product-level trial and follow-up state for dashboard customers."""
import datetime as dt
from app.ops_repurchase import potential

STATE='`sw_ticket`.`dashboard_repurchase_progress`'
HISTORY='`sw_ticket`.`dashboard_repurchase_followup_history`'
STATUSES={'待核实','待跟进','跟进中','暂缓','已成交','已终止'}
OWNERS={'','易永洁','王松','余聪勇'}
PRODUCTS={'zhishu','agent'}
TRIAL_STAGES={'unknown','not_started','promoting','intent','tried'}
TRIAL_MODES={'unknown','online','private'}
SUITABILITY={'unknown','suitable','unsuitable'}
class ProgressError(Exception): pass
class ProgressConflict(ProgressError): pass

def text(value,limit):
    if not isinstance(value,str) or len(value)>limit or '\x00' in value: raise ProgressError('填写内容格式有误。')
    return value.strip()

def date(value):
    if value=='': return None
    try:
        if not isinstance(value,str) or len(value)!=10: raise ValueError()
        return dt.date.fromisoformat(value)
    except ValueError: raise ProgressError('日期格式有误。') from None

def validate_name(snapshot,name):
    if not isinstance(name,str) or name not in potential.customer_names(snapshot): raise ProgressError('客户不在当前看板清单中。')
    return potential.ALIASES.get(name,name)

def current_id(cur,canonical,lock=False):
    cur.execute(f'SELECT id,simple_name FROM {potential.TABLE} WHERE simple_name=%s'+(' FOR UPDATE' if lock else ''),(canonical,))
    rows=cur.fetchall()
    if len(rows)!=1 or rows[0]['simple_name']!=canonical: raise ProgressError('客户未能在数据库中唯一匹配。')
    return rows[0]['id']

def read(snapshot,path):
    import pymysql
    c=potential.connect(path)
    try:
        with c.cursor() as q:
            q.execute('SET SESSION TRANSACTION READ ONLY');q.execute('START TRANSACTION READ ONLY')
            flags=potential.flags_for(snapshot,potential.read_rows(q))
            ids={row['customerId'] for row in flags if row['customerId'] is not None}
            q.execute(f'SELECT customer_id,product,status,owner,next_action,next_date,trial,revision,trial_note,trial_stage,trial_mode,suitability,visited FROM {STATE}')
            records={}
            for r in q.fetchall():
                if r['customer_id'] not in ids: continue
                if r['product'] not in PRODUCTS or r['status'] not in STATUSES or r['trial'] not in (0,1) or r['revision']<1: raise ProgressError('跟进数据格式异常，请联系维护人员。')
                key=f"{r['customer_id']}:{r['product']}"
                records[key]={'status':r['status'],'owner':r['owner'],'nextAction':r['next_action'],
                              'nextDate':r['next_date'].isoformat() if r['next_date'] else '',
                              'trialStage':'tried' if r['trial'] else (r['trial_stage'] if r['trial_stage'] and r['trial_stage']!='tried' else 'unknown'), 'trialMode':r['trial_mode'] or 'unknown', 'suitability':r['suitability'] or 'unknown', 'visited':None if r['visited'] is None else bool(r['visited']),
                              'trial':bool(r['trial']),'trialNote':r['trial_note'] or '', 'version':r['revision'],'history':[]}
            q.execute(f'SELECT customer_id,product,follow_date,content FROM {HISTORY} ORDER BY id')
            for r in q.fetchall():
                key=f"{r['customer_id']}:{r['product']}"
                if key in records: records[key]['history'].append({'date':r['follow_date'].isoformat(),'content':r['content']})
            return {'records':records}
    except (pymysql.MySQLError,potential.PotentialError): raise ProgressError('读取客户跟进数据失败，请稍后重试。') from None
    finally: c.rollback();c.close()

def update(snapshot,path,body):
    import pymysql
    if not isinstance(body,dict): raise ProgressError('请求格式有误。')
    common={'action','customer','product','expectedVersion'}
    action=body.get('action')
    if action=='trial': fields=common|{'trial'}
    elif action=='trial_note': fields=common|{'trialNote'}
    elif action=='details': fields=common|{'trialStage','trialMode','suitability','visited','trialNote'}
    elif action=='followup': fields=common|{'status','owner','nextAction','nextDate','followDate','followText'}|({'visited'} if 'visited' in body else set())
    else: raise ProgressError('请求操作无效。')
    if set(body)!=fields: raise ProgressError('请求格式有误。')
    canonical=validate_name(snapshot,body['customer'])
    product=body['product'];expected=body['expectedVersion']
    if not isinstance(product,str) or product not in PRODUCTS or type(expected) is not int or expected<0: raise ProgressError('请求格式有误。')
    if 'visited' in body and body['visited'] is not None and type(body['visited']) is not bool: raise ProgressError('拜访状态无效。')
    if action=='details':
        if any(not isinstance(body[k],str) or body[k] not in options for k,options in [('trialStage',TRIAL_STAGES),('trialMode',TRIAL_MODES),('suitability',SUITABILITY)]): raise ProgressError('试用或适用状态无效。')
        trial_note=text(body['trialNote'],1000)
    elif action=='trial':
        if type(body['trial']) is not bool: raise ProgressError('试用标记格式有误。')
    elif action=='trial_note':
        trial_note=text(body['trialNote'],1000)
    else:
        status=body['status'];owner=text(body['owner'],80);action_text=text(body['nextAction'],200)
        if not isinstance(status,str) or status not in STATUSES or owner not in OWNERS: raise ProgressError('跟进状态或负责人无效。')
        next_date=date(body['nextDate']); follow_date=date(body['followDate']);follow_text=text(body['followText'],500)
        if (follow_date is None)!= (follow_text==''): raise ProgressError('填写跟进记录时，请同时填写跟进日期和情况。')
        if next_date and not action_text: raise ProgressError('填写计划日期时，请同时填写下一步行动。')
    c=potential.connect(path)
    try:
        with c.cursor() as q:
            q.execute('SET SESSION TRANSACTION READ WRITE');q.execute('START TRANSACTION')
            cid=current_id(q,canonical,True)
            q.execute(f'SELECT revision FROM {STATE} WHERE customer_id=%s AND product=%s FOR UPDATE',(cid,product))
            row=q.fetchone();version=row['revision'] if row else 0
            if version!=expected: raise ProgressConflict('该客户的跟进信息已被更新，请刷新后重试。')
            if row is None:
                q.execute(f'INSERT INTO {STATE} (customer_id,product,status,owner,next_action,next_date,trial,revision) VALUES (%s,%s,%s,%s,%s,%s,%s,1)',(cid,product,'待核实','','',None,0))
            else:
                q.execute(f'UPDATE {STATE} SET revision=revision+1 WHERE customer_id=%s AND product=%s',(cid,product))
            if action=='details': q.execute(f'UPDATE {STATE} SET trial=%s,trial_stage=%s,trial_mode=%s,suitability=%s,visited=%s,trial_note=%s WHERE customer_id=%s AND product=%s',(int(body['trialStage']=='tried'),body['trialStage'],body['trialMode'],body['suitability'],body['visited'],trial_note,cid,product))
            elif action=='trial': q.execute(f'UPDATE {STATE} SET trial=%s,trial_stage=%s WHERE customer_id=%s AND product=%s',(int(body['trial']),'tried' if body['trial'] else 'unknown',cid,product))
            elif action=='trial_note': q.execute(f'UPDATE {STATE} SET trial_note=%s WHERE customer_id=%s AND product=%s',(trial_note,cid,product))
            else:
                q.execute(f'UPDATE {STATE} SET status=%s,owner=%s,next_action=%s,next_date=%s WHERE customer_id=%s AND product=%s',(status,owner,action_text,next_date,cid,product))
                if 'visited' in body: q.execute(f'UPDATE {STATE} SET visited=%s WHERE customer_id=%s AND product=%s',(body['visited'],cid,product))
                if follow_date: q.execute(f'INSERT INTO {HISTORY} (customer_id,product,follow_date,content) VALUES (%s,%s,%s,%s)',(cid,product,follow_date,follow_text))
        c.commit(); return {'version':version+1}
    except pymysql.MySQLError:
        c.rollback(); raise ProgressError('未能确认保存结果，请刷新后检查。') from None
    except Exception:
        c.rollback();raise
    finally: c.close()
