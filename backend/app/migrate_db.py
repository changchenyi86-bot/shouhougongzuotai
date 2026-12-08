"""Copy and verify a workbench database with redacted connection information."""
import argparse
import enum
import hashlib
import itertools
import json
import os
import re
import time
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal
from urllib.parse import quote, quote_plus, unquote

from sqlalchemy import String, func, inspect, select, text, update
from sqlalchemy.engine import make_url

from app import models  # noqa: F401
from app.db import Base, _add_missing_columns, make_engine
from app.renewals import models as renewals  # noqa: F401


def _password_variants(*urls):
    variants = set()
    for raw_url in urls:
        try:
            parsed = make_url(raw_url)
            secrets = [parsed.password]
            for key, value in parsed.query.items():
                if key.lower() in ('password', 'passwd', 'pwd'):
                    secrets.extend(value if isinstance(value, tuple) else (value,))
        except Exception:
            secrets = []
        # Even an invalid URL (for example, an unclosed IPv6 bracket) must not leak its password.
        match = re.match(r'^[A-Za-z][A-Za-z0-9+.-]*://(.*)@', raw_url)
        if match and ':' in match.group(1):
            secrets.append(match.group(1).split(':', 1)[1])
        for secret in secrets:
            if secret:
                decoded = unquote(str(secret))
                variants.update((str(secret), decoded, quote(decoded, safe=''), quote_plus(decoded, safe=''),
                                 repr(decoded)[1:-1], json.dumps(decoded, ensure_ascii=False)[1:-1]))
    return sorted(variants, key=len, reverse=True)


def _redact(message, passwords):
    for password in passwords:
        if '%' in password:
            message = re.sub(re.escape(password), lambda _: '***', message, flags=re.IGNORECASE)
        else:
            message = message.replace(password, '***')
    return message


def _display_url(raw_url, passwords):
    try:
        url = make_url(raw_url)
        if url.get_backend_name() != 'sqlite':
            port = url.port or {'mysql': 3306, 'postgresql': 5432}.get(url.get_backend_name())
            url = url.set(port=port)
        return _redact(url.set(query={}).render_as_string(hide_password=True), passwords)
    except Exception:
        return '<invalid URL>'


def canonical(value):
    if isinstance(value, uuid.UUID):
        return str(value).lower()
    if isinstance(value, datetime):
        value = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
        return value.isoformat(timespec="microseconds")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, enum.Enum):
        return canonical(value.value)
    if isinstance(value, (float, Decimal)):
        return format(value, ".6f")
    if isinstance(value, dict):
        return {str(k): canonical(v) for k, v in sorted(value.items(), key=lambda p: str(p[0]))}
    if isinstance(value, (list, tuple)):
        return [canonical(v) for v in value]
    if isinstance(value, bytes):
        return value.hex()
    return value


def row_bytes(row):
    return json.dumps(canonical(list(row)), ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def database_identity(url):
    parsed = make_url(url)
    dialect = parsed.get_backend_name()
    if dialect == 'sqlite':
        return dialect, os.path.realpath(parsed.database or ':memory:')
    host = (parsed.host or 'localhost').lower()
    if host == 'localhost':
        host = '127.0.0.1'
    port = parsed.port or {'mysql': 3306, 'postgresql': 5432}.get(dialect)
    database = (parsed.database or '').lower() if dialect == 'mysql' else parsed.database
    return dialect, host, port, database


def ordered(conn, table):
    if not table.primary_key.columns:
        raise RuntimeError(f"Table has no primary key: {table.name}")
    collation = {'postgresql': 'C', 'mysql': 'utf8mb4_0900_bin', 'sqlite': 'BINARY'}.get(conn.dialect.name)
    keys = [column.collate(collation) if collation and isinstance(column.type, String) else column
            for column in table.primary_key.columns]
    return conn.execute(select(table).order_by(*keys)).yield_per(1000)


def verify(src, dst, tables):
    ok = True
    for table in tables:
        started = time.monotonic()
        left_hash, right_hash = hashlib.sha256(), hashlib.sha256()
        left_count = right_count = 0
        differences = []
        pk_positions = [list(table.columns).index(c) for c in table.primary_key.columns]
        for a, b in itertools.zip_longest(ordered(src, table), ordered(dst, table)):
            if a is not None:
                left_count += 1
                encoded_a = row_bytes(a)
                left_hash.update(encoded_a + b"\n")
            else:
                encoded_a = None
            if b is not None:
                right_count += 1
                encoded_b = row_bytes(b)
                right_hash.update(encoded_b + b"\n")
            else:
                encoded_b = None
            if encoded_a != encoded_b and len(differences) < 5:
                differences.append({"source": canonical([a[i] for i in pk_positions]) if a else None,
                                    "target": canonical([b[i] for i in pk_positions]) if b else None})
        equal = left_count == right_count and left_hash.digest() == right_hash.digest()
        ok &= equal
        print(f"verify {table.name}: source={left_count} target={right_count} {'OK' if equal else 'MISMATCH'} {time.monotonic()-started:.2f}s")
        if differences:
            print("  differing primary keys: " + json.dumps(differences, ensure_ascii=False))
    return ok


def migrate(source_url, target_url, truncate=False, verify_only=False):
    started = time.monotonic()
    if database_identity(source_url) == database_identity(target_url):
        raise ValueError("Source and target must differ")
    source, target = make_engine(source_url), make_engine(target_url)
    tables = list(Base.metadata.sorted_tables)
    try:
        with source.connect() as src:
            if src.dialect.name in ('mysql', 'postgresql'):
                src = src.execution_options(isolation_level='REPEATABLE READ')
            with src.begin():
                if src.dialect.name == 'mysql':
                    src.execute(text('SET TRANSACTION READ ONLY'))
                elif src.dialect.name == 'postgresql':
                    src.execute(text('SET TRANSACTION READ ONLY'))
                elif src.dialect.name == 'sqlite':
                    src.execute(text('PRAGMA query_only=ON'))
                if not verify_only:
                    with target.connect() as check:
                        present = set(inspect(check).get_table_names())
                        nonempty = [t.name for t in tables if t.name in present and check.scalar(select(func.count()).select_from(t))]
                        if nonempty and not truncate:
                            raise ValueError('Target tables are not empty: ' + ', '.join(nonempty))
                    if target.dialect.name == 'postgresql':
                        with target.begin() as conn:
                            conn.execute(text('CREATE EXTENSION IF NOT EXISTS vector'))
                    Base.metadata.create_all(target)
                    _add_missing_columns(target)
                    with target.connect() as dst:
                        nonempty = [t.name for t in tables if dst.scalar(select(func.count()).select_from(t))]
                        if nonempty and not truncate:
                            raise ValueError('Target tables are not empty: ' + ', '.join(nonempty))
                        dst.commit()
                        if dst.dialect.name == 'mysql':
                            dst.execute(text('SET FOREIGN_KEY_CHECKS=0'))
                            dst.commit()
                        elif dst.dialect.name == 'sqlite':
                            dst.execute(text('PRAGMA foreign_keys=OFF'))
                            dst.commit()
                        try:
                            with dst.begin():
                                if truncate:
                                    if dst.dialect.name == 'postgresql':
                                        names = ', '.join(dst.dialect.identifier_preparer.quote(t.name) for t in tables)
                                        dst.execute(text(f'TRUNCATE TABLE {names} RESTART IDENTITY'))
                                    else:
                                        for table in reversed(tables):
                                            dst.execute(table.delete())
                                delayed = []
                                for table in tables:
                                    t0 = time.monotonic()
                                    count = 0
                                    result = src.execute(select(table)).mappings().yield_per(1000)
                                    while batch := result.fetchmany(1000):
                                        values = [dict(row) for row in batch]
                                        if dst.dialect.name == 'postgresql' and table.name in ('staff', 'teams', 'tickets'):
                                            fields = {'staff': ('team_id',), 'teams': ('lead_id', 'ops_for_team_id'),
                                                      'tickets': ('merged_into_id',)}[table.name]
                                            for row in values:
                                                changes = {field: row[field] for field in fields if row[field] is not None}
                                                if changes:
                                                    delayed.append((table, row['id'], changes))
                                                    row.update({field: None for field in changes})
                                        dst.execute(table.insert(), values)
                                        count += len(batch)
                                    print(f"copy {table.name}: {count} rows {time.monotonic()-t0:.2f}s")
                                for table, row_id, changes in delayed:
                                    dst.execute(update(table).where(table.c.id == row_id).values(**changes))
                            for name in ('alert_events', 'popo_feedback', 'renewal_items', 'token_usage'):
                                table = Base.metadata.tables[name]
                                maximum = dst.scalar(select(func.max(table.c.id))) or 0
                                if dst.dialect.name == 'postgresql':
                                    dst.execute(text("SELECT setval(pg_get_serial_sequence(:table, 'id'), :value, :called)"),
                                                {'table': name, 'value': max(maximum, 1), 'called': maximum > 0})
                                elif dst.dialect.name == 'mysql':
                                    dst.execute(text(f"ALTER TABLE `{name}` AUTO_INCREMENT = {int(maximum) + 1}"))
                            dst.commit()
                            # 一次性灌进大量行后 MySQL 的索引统计还是空表时的样子，查询会选错索引（12-08 演练：
                            # 查某人在群里发过言没有，按 channel 扫了几千行）；灌完重算一遍。PostgreSQL 同理补 ANALYZE。
                            t0 = time.monotonic()
                            if dst.dialect.name == 'mysql':
                                names = ', '.join(f"`{t.name}`" for t in tables)
                                dst.execute(text(f'ANALYZE TABLE {names}')).all()
                            elif dst.dialect.name == 'postgresql':
                                for table in tables:
                                    dst.execute(text(f'ANALYZE {dst.dialect.identifier_preparer.quote(table.name)}'))
                            dst.commit()
                            print(f"analyze: {time.monotonic()-t0:.2f}s")
                        finally:
                            if dst.dialect.name == 'mysql':
                                dst.execute(text('SET FOREIGN_KEY_CHECKS=1'))
                                dst.commit()
                            elif dst.dialect.name == 'sqlite':
                                dst.execute(text('PRAGMA foreign_keys=ON'))
                                dst.commit()
                with target.connect() as dst:
                    ok = verify(src, dst, tables)
        print(f"total {time.monotonic()-started:.2f}s")
        return ok
    finally:
        source.dispose()
        target.dispose()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True)
    parser.add_argument('--target', required=True)
    parser.add_argument('--truncate', action='store_true')
    parser.add_argument('--verify', action='store_true', help='Only compare existing databases; copy also verifies by default')
    parser.add_argument('--verify-only', action='store_true', help='Only compare existing databases')
    args = parser.parse_args()
    passwords = _password_variants(args.source, args.target)
    print(f"source: {_display_url(args.source, passwords)}")
    print(f"target: {_display_url(args.target, passwords)}")
    try:
        return 0 if migrate(args.source, args.target, args.truncate, args.verify or args.verify_only) else 1
    except Exception as exc:
        print(f"Migration failed ({type(exc).__name__}): {_redact(str(exc), passwords)}")
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
