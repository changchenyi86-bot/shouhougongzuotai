"""Read and update the explicitly permitted potential-customer field."""
import datetime as dt
import json
from pathlib import Path

ALIASES = {'国新证劵': '国新证券', '温氏集团': '温氏股份'}
TABLE = '`sw_ticket`.`biz_customer_repurchase`'
PRODUCTS = {'zhishu': ('recommend_zhishu', 'is_potential_bi'), 'agent': ('recommend_platform_agent', 'is_potential_platform')}
FLAG_FIELDS = ('is_potential_customer', 'is_potential_bi', 'is_potential_platform', 'recommend_zhishu', 'recommend_platform_agent')

class PotentialError(Exception):
    pass

class PotentialConflict(PotentialError):
    pass

def connect(path):
    import pymysql
    path = Path(path) if path else None
    if not path or not path.is_file() or path.stat().st_mode & 0o077:
        raise PotentialError('客户标记服务未配置。')
    try:
        cfg = json.loads(path.read_text())
        if cfg.get('type') != 'mysql' or cfg.get('readOnly') is not True:
            raise PotentialError('客户标记服务配置异常。')
        return pymysql.connect(host=cfg['host'], port=int(cfg.get('port', 3306)),
            user=cfg['username'], password=cfg['password'], database='sw_ticket',
            charset='utf8mb4', cursorclass=pymysql.cursors.DictCursor,
            connect_timeout=10, read_timeout=20, write_timeout=20, autocommit=False)
    except (KeyError, ValueError, OSError, pymysql.MySQLError):
        raise PotentialError('客户标记数据库连接失败。') from None

def customer_names(snapshot):
    customers = snapshot.get('customers')
    if not isinstance(customers, list) or not customers:
        raise PotentialError('客户清单不可用。')
    names = [str(row.get('customer') or '').strip() for row in customers]
    if not all(names) or len(names) != len(set(names)):
        raise PotentialError('客户清单存在重复或无效名称。')
    return names

def flags_for(snapshot, rows):
    names = customer_names(snapshot)
    by_name = {}
    for row in rows:
        name = str(row.get('simple_name') or '').strip()
        if not name or name in by_name or any(row.get(col) not in (None, 0, 1) for col in FLAG_FIELDS):
            raise PotentialError('数据库客户或标记数据异常。')
        if ((row['is_potential_customer'] == 1) != (row['recommend_zhishu'] == 1 or row['recommend_platform_agent'] == 1)
            or (row['is_potential_bi'] == 1) != (row['recommend_zhishu'] == 1)
            or (row['is_potential_platform'] == 1) != (row['recommend_platform_agent'] == 1)):
            raise PotentialError('客户标记口径不一致，请检查原始数据。')
        by_name[name] = row
    result = []
    for name in names:
        row = by_name.get(ALIASES.get(name, name))
        result.append({'customer': name, 'customerId': row['id'] if row else None,
                       'zhishu': row['recommend_zhishu'] == 1 if row else None,
                       'agent': row['recommend_platform_agent'] == 1 if row else None})
    return result

def read_rows(cur):
    cur.execute(f'SELECT id,simple_name,is_potential_customer,is_potential_bi,is_potential_platform,recommend_zhishu,recommend_platform_agent FROM {TABLE}')
    return cur.fetchall()

def read(snapshot, path):
    import pymysql
    conn = connect(path)
    try:
        with conn.cursor() as cur:
            cur.execute('SET SESSION TRANSACTION READ ONLY')
            cur.execute('START TRANSACTION READ ONLY')
            flags = flags_for(snapshot, read_rows(cur))
        return {'flags': flags, 'queriedAt': dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec='seconds')}
    except pymysql.MySQLError:
        raise PotentialError('读取客户标记失败，请稍后重试。') from None
    finally:
        conn.rollback(); conn.close()

def update(snapshot, path, customer, team, desired, expected):
    import pymysql
    if not isinstance(customer, str) or not isinstance(team, str) or team not in PRODUCTS or not isinstance(desired, bool) or not isinstance(expected, bool):
        raise PotentialError('标记请求格式有误。')
    if customer not in customer_names(snapshot):
        raise PotentialError('客户不在当前看板清单中。')
    column, legacy_column = PRODUCTS[team]
    canonical = ALIASES.get(customer, customer)
    conn = connect(path)
    try:
        with conn.cursor() as cur:
            cur.execute('SET SESSION TRANSACTION READ WRITE')
            cur.execute('START TRANSACTION')
            cur.execute(f'SELECT id,simple_name,is_potential_customer,is_potential_bi,is_potential_platform,recommend_zhishu,recommend_platform_agent FROM {TABLE} WHERE simple_name=%s FOR UPDATE', (canonical,))
            rows = cur.fetchall()
            if len(rows) != 1 or rows[0]['simple_name'] != canonical:
                raise PotentialError('客户未能在数据库中唯一匹配。')
            row = rows[0]
            if any(row[col] not in (None, 0, 1) for col in FLAG_FIELDS):
                raise PotentialError('客户标记数据异常。')
            if ((row['is_potential_customer'] == 1) != (row['recommend_zhishu'] == 1 or row['recommend_platform_agent'] == 1)
                or (row['is_potential_bi'] == 1) != (row['recommend_zhishu'] == 1)
                or (row['is_potential_platform'] == 1) != (row['recommend_platform_agent'] == 1)):
                raise PotentialConflict('客户标记数据不一致，请刷新后检查。')
            if (row[column] == 1) != expected:
                raise PotentialConflict('客户标记已被其他人修改，请刷新后重试。')
            if desired != expected:
                zhishu = desired if team == 'zhishu' else row['recommend_zhishu'] == 1
                agent = desired if team == 'agent' else row['recommend_platform_agent'] == 1
                mark = 1 if desired else None
                cur.execute(f'UPDATE {TABLE} SET `{column}`=%s, `{legacy_column}`=%s, is_potential_customer=%s, updated_at=updated_at WHERE id=%s AND `{column}` <=> %s AND `{legacy_column}` <=> %s',
                            (mark, mark, 1 if zhishu or agent else None, row['id'], row[column], row[legacy_column]))
                if cur.rowcount != 1: raise PotentialConflict('客户标记已变化，请刷新后重试。')
            flags = flags_for(snapshot, read_rows(cur))
        conn.commit()
        return {'flags': flags, 'queriedAt': dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec='seconds')}
    except pymysql.MySQLError:
        conn.rollback()
        raise PotentialError('未能确认标记是否保存，请刷新后检查。') from None
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
