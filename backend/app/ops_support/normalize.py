"""Normalize verified YouData query exports. Credentials and raw logs stay outside the Site."""
import argparse, collections, datetime, hashlib, json, re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

def read_result(path):
    obj = json.loads(path.read_text())
    if obj.get('code') != 200:
        raise ValueError(f'{path.name}: query unsuccessful')
    body = obj.get('body') or []
    if int(obj.get('count', -1)) != len(body):
        raise ValueError(f'{path.name}: result is truncated')
    return [dict(zip(obj['head'], row)) for row in body]

def secret_redact(text):
    text = str(text or '')
    text = re.sub(r'(?i)(Bearer\s+)[A-Za-z0-9._-]{20,}', r'\1[敏感值已隐藏]', text)
    text = re.sub(r'(?i)((?:tokenKey|api[_-]?key|password|passwd|access[_-]?token|secret[_-]?key)[\"\x27]?\s*[=:：]\s*[\"\x27]?)[A-Za-z0-9_./+=-]{12,}', r'\1[敏感值已隐藏]', text)
    text = re.sub(r'\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}', '[敏感值已隐藏]', text)
    text = re.sub(r'\bsk-[A-Za-z0-9_-]{20,}', '[敏感值已隐藏]', text)
    return text

def clean_name(v):
    return re.sub(r'\s+', ' ', str(v or '').strip())

def entity_key(audience, value):
    return audience + ':' + hashlib.sha256(str(value).encode()).hexdigest()[:20]

def normalize(raw):
    grouped = collections.defaultdict(list)
    for row in raw:
        if row['dialog_node_id'] is None:
            raise ValueError('Missing stable question ID')
        grouped[str(row['dialog_node_id'])].append(row)
    records=[]
    for node_id, group in grouped.items():
        for field in ['助手ID','提问时间','会话id','用户id','nick','if_user','用户问题','用户反馈','反馈详情']:
            if len({str(r[field]) for r in group}) != 1:
                raise ValueError(f'Question identity or feedback conflict at node {node_id}, field {field}')
        names={clean_name(r['user_name']) for r in group if clean_name(r['user_name'])}
        if len(names)>1:
            raise ValueError(f'Ambiguous customer name at node {node_id}')
        row=group[0]
        assistant=int(row['助手ID'])
        if assistant not in [1770,2467,1740,2460]:
            raise ValueError('Unmapped assistant ID')
        audience='external' if str(row['if_user'])=='0' else 'internal'
        team='bi' if assistant in [1770,2467] else 'platform'
        name=next(iter(names), '') or clean_name(row['nick'])
        if not name or (audience=='external' and not names) or row['用户id'] is None:
            raise ValueError(f'Missing usable identity at node {node_id}')
        raw_feedback=row['用户反馈']
        feedback={'1':'positive','0':'negative','-1':'none','None':'none'}.get(str(raw_feedback))
        if feedback is None:
            raise ValueError('Unknown feedback enum')
        comment=''
        if row['反馈详情']:
            try:
                detail=json.loads(row['反馈详情'])
                if isinstance(detail,dict):
                    content=detail.get('content') or ''
                    labels=detail.get('labels') or []
                    if isinstance(labels,list):
                        labels=[str(v) for v in labels if isinstance(v,(str,int,float))]
                    else:
                        labels=[]
                    comment=str(content)+(('\n反馈标签：'+'、'.join(labels)) if labels else '')
            except (ValueError,TypeError):
                comment=str(row['反馈详情'])
        at=row['提问时间']
        records.append({'id':'real-'+node_id,'date':at[:10],'time':at[11:19],
            'team':team,'audience':audience,
            'entityId':entity_key(audience,name),
            'name':name,'feedback':feedback,'question':secret_redact(row['用户问题']),
            'answer':'','comment':secret_redact(comment), 'sessionId':str(row['会话id'])})
    return sorted(records,key=lambda r:(r['date'],r['time'],r['id']),reverse=True)

def final_answers(raw):
    result={}
    for row in raw:
        try: details=json.loads(row['回答详情'])
        except (ValueError,TypeError): continue
        if not isinstance(details,dict) or details.get('finalAnswer') is not True: continue
        content=str(row.get('agent操作') or '').strip()
        if not content: continue
        key='real-'+str(row['dialog_node_id']); log_id=int(row['id(售后智能体问答日志)'])
        if key not in result or log_id>result[key]['logId']:
            result[key]={'text':secret_redact(content[:60000]),'truncated':len(content)>60000,'logId':log_id}
    return {k:{'text':v['text'],'truncated':v['truncated']} for k,v in result.items()}
