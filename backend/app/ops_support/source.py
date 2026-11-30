"""Read the approved support-chat table in one consistent, read-only transaction.

Credentials and raw operation payloads never enter the published snapshot.
"""
import collections
import datetime as dt
import json
import os
from pathlib import Path

TABLE = '`sw_ticket`.`ods_aichat_model_detail_d`'
SOURCE_TABLE = 'sw_ticket.ods_aichat_model_detail_d'
ASSISTANTS = (1770, 2467, 1740, 2460)
PREDICATE = 'assistant_id IN (%s,%s,%s,%s) AND create_time < %s'
FINAL_FLAG = "CASE WHEN JSON_VALID(answer_detail) THEN JSON_EXTRACT(answer_detail, '$.finalAnswer') ELSE NULL END"


class SourceError(Exception):
    pass


def connection_file(config):
    return os.environ.get('OPS_SUPPORT_DB_CONFIG_FILE') or config.get('mysqlConnectionFile')


def load_connection(config):
    filename = connection_file(config)
    if not filename or not Path(filename).is_file():
        raise SourceError('数据库连接配置不可用。')
    path = Path(filename)
    if path.stat().st_mode & 0o077:
        raise SourceError('数据库连接文件须仅服务账号可读。')
    try:
        value = json.loads(path.read_text())
        if value.get('type') != 'mysql' or value.get('readOnly') is not True:
            raise ValueError()
        return dict(host=value['host'], port=int(value.get('port', 3306)),
                    user=value['username'], password=value['password'], database='sw_ticket',
                    charset='utf8mb4', autocommit=False,
                    connect_timeout=int(value.get('connectTimeoutSeconds', 10)),
                    read_timeout=180, write_timeout=30)
    except (KeyError, ValueError, TypeError):
        raise SourceError('数据库配置须为 MySQL 且启用只读模式。') from None


def map_question(row):
    # The user confirmed the source's manually maintained display names as authoritative.
    # supt_name is a support owner, not the question author's nickname.
    return {'助手ID': row['assistant_id'], '提问时间': str(row['create_time']),
            'dialog_node_id': row['dialog_node_id'], '会话id': row['dialog_id'],
            '用户id': row['user_id'], 'user_name': row['simple_name'],
            'nick': '', 'if_user': row['if_user'], '用户问题': row['user_question'],
            '用户反馈': row['if_feedback'], '反馈详情': row['feedback_info']}


def merge_question_feedback(rows):
    """Resolve feedback versions without discarding historical identity conflicts."""
    grouped = collections.defaultdict(list)
    for row in rows:
        try:
            synced = dt.datetime.fromisoformat(str(row['sync_at']))
        except (KeyError, ValueError, TypeError):
            raise SourceError('反馈批次时间缺失或格式异常，已保留上次完整数据。') from None
        if str(row['if_feedback']) not in ('-1', '0', '1', 'None'):
            raise SourceError('用户反馈枚举发生变化，已保留上次完整数据。')
        grouped[str(row['dialog_node_id'])].append((synced, row))

    unique = {}
    for group in grouped.values():
        latest = max(synced for synced, _ in group)
        current = [row for synced, row in group if synced == latest]
        # The flag and detail form one version. A tie is safe only if both agree.
        if len({(str(row['if_feedback']), str(row['feedback_info'])) for row in current}) != 1:
            raise SourceError('同一问题最新批次的反馈或详情存在冲突，已保留上次完整数据。')
        selected = current[0]
        for _, row in group:
            mapped = map_question({**row, 'if_feedback': selected['if_feedback'],
                                   'feedback_info': selected['feedback_info']})
            # Retain every identity variant for normalize() to validate; collapse
            # only rows that are identical after resolving the feedback pair.
            unique[json.dumps(mapped, ensure_ascii=False, sort_keys=True)] = mapped
    return list(unique.values())


def watermark(config, cutoff):
    """Read only batch metadata; do not transfer question or answer bodies."""
    try:
        import pymysql
    except ImportError:
        raise SourceError('刷新运行环境缺少 PyMySQL。') from None
    connection = None
    try:
        connection = pymysql.connect(**load_connection(config), cursorclass=pymysql.cursors.DictCursor)
        with connection.cursor() as cursor:
            cursor.execute('SET SESSION TRANSACTION READ ONLY')
            cursor.execute("SET SESSION time_zone = '+08:00'")
            cursor.execute('SET SESSION MAX_EXECUTION_TIME = 30000')
            cursor.execute('START TRANSACTION READ ONLY')
            cursor.execute(f'SELECT COUNT(*) AS raw_rows, MAX(sync_at) AS latest_sync FROM {TABLE} WHERE {PREDICATE}',
                           (*ASSISTANTS, cutoff))
            row = cursor.fetchone()
            if not row['raw_rows'] or row['latest_sync'] is None:
                raise SourceError('源表暂时为空，已保留上次完整数据，稍后自动重试。')
            return {'sourceRawRows': int(row['raw_rows']), 'sourceLatestSync': str(row['latest_sync'])}
    except pymysql.MySQLError as error:
        code = error.args[0] if error.args and isinstance(error.args[0], int) else '未知'
        raise SourceError(f'检查数据源失败（代码 {code}），已保留上次完整数据。') from None
    finally:
        if connection is not None:
            try:
                connection.rollback()
            finally:
                connection.close()


def map_answer(row):
    log_id = str(row['dialog_log_id'])
    if not log_id.isdigit():
        raise SourceError('最终回答日志标识格式发生变化，已保留旧数据。')
    return {'助手ID': row['assistant_id'], 'dialog_node_id': row['dialog_node_id'],
            'id(售后智能体问答日志)': int(log_id),
            # SQL selected only the JSON boolean true, not a truthy string/number.
            '回答详情': '{"finalAnswer":true}', 'agent操作': row['action_content']}


def merge_final_answers(rows):
    """One answer log may carry a main reply plus a later follow-up, both flagged final.

    The row's payload records the latest message, so the follow-up goes last. Any other
    shape of disagreement stays a conflict and keeps the previous snapshot.
    """
    grouped = collections.defaultdict(list)
    for row in rows:
        grouped[(str(row['dialog_node_id']), str(row['dialog_log_id']))].append(row)
    merged = []
    for group in grouped.values():
        contents = list(dict.fromkeys(str(r['action_content'] or '').strip() for r in group))
        if len(contents) > 1:
            hints = {str(r.get('last_content') or '').strip()[:100] for r in group} - {''}
            latest = [c for c in contents if any(c.startswith(h) for h in hints)]
            if len(contents) != 2 or len(latest) != 1:
                raise SourceError('同一回答记录存在无法判断先后的多条最终回答，已保留旧数据。')
            contents = [c for c in contents if c != latest[0]] + latest
        merged.append(map_answer({**group[0], 'action_content': '\n\n'.join(contents)}))
    return merged


def annotate(records, config):
    """Preserve the accepted MySQL source identity policy."""
    return {'identityPolicy': '以新版数据源为准，按 simple_name 去重显示，按 if_user 分类'}


def fetch(config, cutoff, phase=lambda _: None):
    try:
        import pymysql
    except ImportError:
        raise SourceError('刷新运行环境缺少 PyMySQL，请使用已配置的数据库环境。') from None
    options = load_connection(config)
    connection = None
    try:
        connection = pymysql.connect(**options, cursorclass=pymysql.cursors.DictCursor)
        with connection.cursor() as cursor:
            cursor.execute('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
            cursor.execute('SET SESSION TRANSACTION READ ONLY')
            cursor.execute('SET SESSION MAX_EXECUTION_TIME = 120000')
            cursor.execute("SET SESSION time_zone = '+08:00'")
            cursor.execute('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY')
            cursor.execute('SELECT @@session.transaction_read_only AS read_only')
            if cursor.fetchone()['read_only'] != 1:
                raise SourceError('未能启用数据库只读事务。')
            # Fail explicitly if a renamed column or storage engine changes the contract.
            cursor.execute("SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=%s AND TABLE_NAME=%s",
                           ('sw_ticket', 'ods_aichat_model_detail_d'))
            table = cursor.fetchone()
            if not table or table['ENGINE'] != 'InnoDB':
                raise SourceError('源表不支持所需的一致性快照。')
            params = (*ASSISTANTS, cutoff)
            phase('正在读取源表汇总和数据截止时间…')
            cursor.execute(f'''SELECT COUNT(*) AS raw_rows, COUNT(DISTINCT dialog_node_id) AS questions,
                MIN(create_time) AS first_question, MAX(create_time) AS latest_question,
                MAX(sync_at) AS latest_sync,
                SUM(dialog_node_id IS NULL OR dialog_node_id='') AS missing_nodes,
                SUM(simple_name IS NULL OR TRIM(simple_name)='') AS missing_names,
                SUM(answer_detail IS NOT NULL AND answer_detail<>'' AND NOT JSON_VALID(answer_detail)) AS invalid_answers
                FROM {TABLE} WHERE {PREDICATE}''', params)
            totals = cursor.fetchone()
            if not totals['questions'] or any(totals[k] for k in ('missing_nodes', 'missing_names', 'invalid_answers')):
                raise SourceError('源表存在空数据、缺失身份或无法解析的回答，本次未替换数据。')
            cursor.execute(f'''SELECT assistant_id AS `助手ID`, if_user,
                COUNT(DISTINCT dialog_node_id) AS `问答节点数`,
                MIN(create_time) AS `最早提问`, MAX(create_time) AS `最近提问`
                FROM {TABLE} WHERE {PREDICATE} GROUP BY assistant_id, if_user''', params)
            aggregate = cursor.fetchall()
            phase('正在按问题节点读取提问和反馈…')
            # Keep batch time to select feedback updates. Historical identity
            # variants still reach normalize() and remain subject to validation.
            cursor.execute(f'''SELECT DISTINCT assistant_id, create_time, dialog_node_id,
                dialog_id, user_id, simple_name, if_user, user_question, if_feedback, feedback_info, sync_at
                FROM {TABLE} WHERE {PREDICATE}''', params)
            raw = merge_question_feedback(cursor.fetchall())
            if len({str(row['dialog_node_id']) for row in raw}) != totals['questions']:
                raise SourceError('提问明细与源表节点总数不一致。')
            phase('正在读取已标记的最终回答…')
            cursor.execute(f'''SELECT DISTINCT assistant_id, dialog_node_id, dialog_log_id, action_content,
                CASE WHEN JSON_VALID(payload) THEN LEFT(JSON_UNQUOTE(JSON_EXTRACT(payload, '$.content')), 200) END AS last_content
                FROM {TABLE} WHERE {PREDICATE}
                AND JSON_TYPE({FINAL_FLAG})='BOOLEAN' AND {FINAL_FLAG}=CAST('true' AS JSON)''', params)
            answers = merge_final_answers(cursor.fetchall())
            metadata = {'sourceType': 'mysql', 'sourceName': SOURCE_TABLE,
                        'sourceTable': SOURCE_TABLE, 'sourceRawRows': int(totals['raw_rows']),
                        'sourceLatestSync': str(totals['latest_sync']),
                        'sourceIdentityField': 'simple_name', 'sourceReadOnly': True,
                        'sourceFeedbackPolicy': 'latest_sync_at_per_question'}
            return raw, answers, aggregate, metadata
    except pymysql.MySQLError as error:
        code = error.args[0] if error.args and isinstance(error.args[0], int) else '未知'
        raise SourceError(f'数据库只读查询失败（代码 {code}），已保留上次完整数据。') from None
    finally:
        if connection is not None:
            try:
                connection.rollback()
            finally:
                connection.close()
