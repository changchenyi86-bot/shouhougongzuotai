"""Edit customer-owned fields without losing the original contact text."""
from app.ops_repurchase import potential, contacts

TABLE = '`sw_ticket`.`biz_customer_repurchase`'
AUDIT_TABLE = '`sw_ticket`.`dashboard_repurchase_customer_edit_history`'
LIMITS = {'sale_name': 60, 'contact_name': 400}

class CustomerEditError(Exception):
    pass

class CustomerEditConflict(CustomerEditError):
    pass

def validate_customer(snapshot, customer):
    if not isinstance(customer, str) or customer not in potential.customer_names(snapshot):
        raise CustomerEditError('客户不在当前看板清单中。')
    return potential.ALIASES.get(customer, customer)

def read_locked(cur, canonical, lock=False):
    cur.execute(f'SELECT id,simple_name,sale_name,contact_name FROM {TABLE} WHERE simple_name=%s' + (' FOR UPDATE' if lock else ''), (canonical,))
    rows = cur.fetchall()
    if len(rows) != 1 or rows[0]['simple_name'] != canonical:
        raise CustomerEditError('客户未能在数据库中唯一匹配。')
    return rows[0]

def read(snapshot, path, customer):
    import pymysql
    canonical = validate_customer(snapshot, customer)
    conn = potential.connect(path)
    try:
        with conn.cursor() as cur:
            cur.execute('SET SESSION TRANSACTION READ ONLY')
            cur.execute('START TRANSACTION READ ONLY')
            row = read_locked(cur, canonical)
        return {'customer': customer, 'customerId': row['id'], 'fields': {k: row[k] for k in LIMITS}}
    except pymysql.MySQLError:
        raise CustomerEditError('读取客户资料失败，请稍后重试。') from None
    finally:
        conn.rollback()
        conn.close()

def overlay(snapshot, path):
    """Read editable columns live; never disclose unparsed source text in the list."""
    import pymysql
    names = potential.customer_names(snapshot)
    conn = potential.connect(path)
    try:
        with conn.cursor() as cur:
            cur.execute('SET SESSION TRANSACTION READ ONLY')
            cur.execute('START TRANSACTION READ ONLY')
            cur.execute(f'SELECT id,simple_name,sale_name,contact_name FROM {TABLE}')
            rows = cur.fetchall()
        by_name = {row['simple_name']: row for row in rows}
        if len(by_name) != len(rows) or any(potential.ALIASES.get(name, name) not in by_name for name in names):
            raise CustomerEditError('客户清单与数据库未能完整匹配。')
        result = []
        for item in snapshot['customers']:
            row = by_name[potential.ALIASES.get(item['customer'], item['customer'])]
            details = contacts.team_contacts(row['contact_name'])
            def aggregate(key):
                return '；'.join(dict.fromkeys(part for detail in details for part in detail[key].split('；') if part))
            result.append({**item, 'sales': (row['sale_name'] or '').strip(), 'contactDetails': details,
                           'contact': aggregate('contact'), 'method': aggregate('method')})
        return {**snapshot, 'customers': result}
    except pymysql.MySQLError:
        raise CustomerEditError('客户资料读取失败，请稍后重试。') from None
    finally:
        conn.rollback()
        conn.close()

def update(snapshot, path, payload):
    import pymysql
    if not isinstance(payload, dict) or set(payload) != {'customer', 'customerId', 'expected', 'fields'}:
        raise CustomerEditError('客户资料请求格式有误。')
    canonical = validate_customer(snapshot, payload['customer'])
    expected, fields = payload['expected'], payload['fields']
    if type(payload['customerId']) is not int or not isinstance(expected, dict) or not isinstance(fields, dict) or not fields or set(fields) != set(expected) or not set(fields).issubset(LIMITS):
        raise CustomerEditError('客户资料请求格式有误。')
    for key, value in fields.items():
        if not isinstance(value, str) or len(value) > LIMITS[key] or any(ord(c) < 32 and c not in '\n\r\t' for c in value):
            raise CustomerEditError('客户资料格式或长度有误。')
        if expected[key] is not None and not isinstance(expected[key], str):
            raise CustomerEditError('客户资料原值无效。')
    conn = potential.connect(path)
    try:
        with conn.cursor() as cur:
            cur.execute('SET SESSION TRANSACTION READ WRITE')
            cur.execute('START TRANSACTION')
            row = read_locked(cur, canonical, lock=True)
            if row['id'] != payload['customerId'] or any(row[key] != expected[key] for key in fields):
                raise CustomerEditConflict('客户资料已变化，请重新打开后再修改。')
            changed = {key: value for key, value in fields.items() if value != (row[key] or '')}
            if changed:
                assignments = ','.join(f'`{key}`=%s' for key in changed)
                cur.execute(f'UPDATE {TABLE} SET {assignments}, updated_at=updated_at WHERE id=%s', (*changed.values(), row['id']))
                if cur.rowcount != 1:
                    raise CustomerEditConflict('客户资料未能更新，请重新打开后再修改。')
                for key, value in changed.items():
                    cur.execute(f'INSERT INTO {AUDIT_TABLE} (customer_id,field_name,old_value,new_value) VALUES (%s,%s,%s,%s)',
                                (row['id'], key, row[key], value))
            result = read_locked(cur, canonical)
            if any(result[key] != value for key, value in changed.items()):
                raise CustomerEditError('客户资料回读不一致，已取消保存。')
        conn.commit()
        return {'customer': payload['customer'], 'customerId': result['id'], 'fields': {k: result[k] for k in LIMITS}}
    except pymysql.MySQLError:
        conn.rollback()
        raise CustomerEditError('未能确认资料是否保存，请重新打开查看。') from None
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
