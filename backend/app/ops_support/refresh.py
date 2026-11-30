"""MySQL refresh; invoke as a module in a child process."""
import argparse
import collections
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import shutil
import sys
import time
from app.config import settings
from app.ops_support import normalize as normalizer, source as mysql_source

ROOT = Path(__file__).resolve().parents[2]
LOCAL = Path(settings.ops_data_dir)
TZ = dt.timezone(dt.timedelta(hours=8))
MODEL = '智能客服会话明细'
TEAMS = {'bi': (1770, 2467), 'platform': (1740, 2460)}

class SyncError(Exception):
    pass


def now():
    return dt.datetime.now(TZ).isoformat(timespec='seconds')


def read_json(path, default=None):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temp = path.with_name(path.name + '.tmp-' + str(os.getpid()))
    try:
        with temp.open('w') as out:
            json.dump(value, out, ensure_ascii=False, separators=(',', ':'))
            out.flush()
            os.fsync(out.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def status():
    config = {'mysqlConnectionFile': settings.ops_support_db_config_file}
    state = read_json(LOCAL / 'status.json', {})
    LOCAL.mkdir(parents=True, exist_ok=True, mode=0o700)
    LOCAL.chmod(0o700)
    with (LOCAL / 'refresh.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            busy = False
        except BlockingIOError:
            busy = True
    if state.get('state') == 'running' and not busy:
        state = {**state, 'state': 'failed', 'message': '上次更新意外中断，已保留上次完整数据。'}
    credential = mysql_source.connection_file(config)
    automatic = read_json(LOCAL / 'auto-check.json', {})
    return {**state, 'lastCheckedAt': automatic.get('checkedAt'), 'autoCheckState': automatic.get('state'),
            'busy': busy, 'available': bool(credential and Path(credential).is_file()),
            'schedule': config.get('schedule', ''), 'timezone': 'Asia/Shanghai'}



def reconcile(records, aggregate):
    expected = collections.Counter()
    for row in aggregate:
        key = ('bi' if int(row['助手ID']) in TEAMS['bi'] else 'platform',
               'external' if str(row['if_user']) == '0' else 'internal')
        expected[key] += int(row['问答节点数'])
    if collections.Counter((r['team'], r['audience']) for r in records) != expected:
        raise SyncError('提问明细与独立汇总不一致，已保留上次完整数据。')


def checked_answers(rows):
    seen = {}
    for row in rows:
        try:
            detail = json.loads(row['回答详情'])
        except (ValueError, TypeError):
            raise SyncError('最终回答标记存在无法解析的记录，已保留旧数据。') from None
        if not isinstance(detail, dict) or detail.get('finalAnswer') is not True:
            continue
        key = (str(row['dialog_node_id']), int(row['id(售后智能体问答日志)']))
        content = str(row.get('agent操作') or '').strip()
        if key in seen and seen[key] != content:
            raise SyncError('同一回答记录存在内容冲突，已保留旧数据。')
        seen[key] = content
    return normalizer.final_answers(rows)


def publish(records, answers, raw_count, cutoff, root=ROOT, data_dir=None, source_metadata=None):
    if not records:
        raise SyncError('本次未取得提问记录，已保留旧数据。')
    out = Path(data_dir) if data_dir is not None else root / 'public/data'
    old = read_json(out / 'real-snapshot.json', {})
    ids = {r['id'] for r in records}
    if any(r['id'] not in ids for r in old.get('entries', [])):
        raise SyncError('历史提问数量出现缺失，已保留旧数据，请核查源数据变化。')
    answers = {k: v for k, v in answers.items() if k in ids}
    old_pattern = old.get('metadata', {}).get('answersPath')
    if old_pattern:
        if not re.fullmatch(r'/data/(?:answers|answer-versions/[0-9a-f]{20})/\{date\}\.json', old_pattern):
            raise SyncError('上次回答索引格式异常，本次未替换数据。')
        old_ids = set()
        for day in {r['date'] for r in old.get('entries', [])}:
            old_file = out / old_pattern.replace('{date}', day).removeprefix('/data/')
            previous_answers = read_json(old_file)
            if previous_answers is None:
                raise SyncError('上次回答文件缺失，本次未替换数据。')
            old_ids.update(previous_answers)
        if old_ids - set(answers):
            raise SyncError('已取得的历史回答出现缺失，已保留旧数据，请核查源数据变化。')
    # Immutable generation: existing readers keep their answer files while the pointer changes.
    by_day = {}
    for day in {r['date'] for r in records}:
        keys = {r['id'] for r in records if r['date'] == day}
        by_day[day] = {k: v for k, v in answers.items() if k in keys}
    generation = hashlib.sha256(json.dumps(by_day, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:20]
    directory = out / 'answer-versions' / generation
    (out / 'answer-versions').mkdir(parents=True, exist_ok=True, mode=0o700)
    for day, value in by_day.items():
        atomic_json(directory / (day + '.json'), value)
    historical = [r for r in records if r['team'] == 'bi' and
                  '2026-08-29 00:00:00' <= r['date'] + ' ' + r['time'] < '2026-09-04 18:00:00']
    times = [r['date'] + ' ' + r['time'] for r in records]
    previous_metadata = {key: value for key, value in old.get('metadata', {}).items()
                         if not key.startswith('source') and key not in
                         ('unresolvedIdentityQuestions', 'identityPolicy')}
    metadata = {**previous_metadata, 'modelId': 132872, 'sourceName': MODEL, 'kind': 'verified_snapshot',
                'syncedAt': now(), 'firstQuestion': min(times), 'latestQuestion': max(times),
                'periodEnd': max(times)[:10], 'queriedUntilExclusive': cutoff,
                'totalQuestions': len(records), 'rawGroupedRows': raw_count,
                'deduplicatedRows': raw_count - len(records), 'answerCount': len(answers),
                'historicalReconciled': len(historical) == 247 and len({r['sessionId'] for r in historical}) == 78,
                'answersPath': '/data/answer-versions/' + generation + '/{date}.json',
                'internalIdentity': 'usage_name', 'customerIdentity': 'customer_name',
                'feedbackMapping': {'positive': 1, 'negative': 0, 'none': [-1, None]}}
    if source_metadata:
        metadata.pop('modelId', None)
        metadata.update(source_metadata)
    atomic_json(out / 'real-snapshot.json', {'metadata': metadata, 'entries': records})
    # Keep current/previous versions and seven days for readers with an older snapshot.
    previous_version = old_pattern.split('/')[-2] if old_pattern else ''
    expiration = dt.datetime.now().timestamp() - 7 * 86400
    try:
        for candidate in (out / 'answer-versions').iterdir():
            if (re.fullmatch(r'[0-9a-f]{20}', candidate.name) and candidate.name not in {generation, previous_version}
                    and not candidate.is_symlink() and candidate.is_dir() and candidate.stat().st_mtime < expiration):
                shutil.rmtree(candidate)
    except OSError:
        pass
    return metadata


def acquire_refresh_lock(lock):
    # Status probes hold this same lock only briefly; do not skip a scheduled run for one.
    for attempt in range(4):
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except BlockingIOError:
            if attempt < 3:
                time.sleep(0.05)
    return False


def should_refresh(mark, metadata, current, settle_seconds=90):
    if metadata.get('sourceType') == 'mysql' and all(metadata.get(k) == value for k, value in mark.items()):
        return False, 'unchanged'
    updated = dt.datetime.fromisoformat(mark['sourceLatestSync']).replace(tzinfo=TZ)
    if (current - updated).total_seconds() < settle_seconds:
        return False, 'settling'
    return True, 'changed'


def run_refresh(only_if_source_updated=False):
    LOCAL.mkdir(parents=True, exist_ok=True, mode=0o700)
    LOCAL.chmod(0o700)
    with (LOCAL / 'refresh.lock').open('a') as lock:
        if not acquire_refresh_lock(lock):
            return {'state': 'running', 'busy': True, 'message': '已有更新正在执行。'}
        started = now()
        attempt = os.environ.get('DASHBOARD_SCHEDULE_ATTEMPT')
        def phase(message):
            atomic_json(LOCAL / 'status.json', {'state': 'running', 'startedAt': started, 'message': message,
                                              **({'scheduleAttempt': attempt} if attempt else {})})
        try:
            signal.signal(signal.SIGALRM, lambda *_: (_ for _ in ()).throw(SyncError('更新超过15分钟，已保留旧数据，请稍后重试。')))
            signal.alarm(900)
            cutoff = started[:19].replace('T', ' ')
            config = {'source': 'mysql', 'mysqlConnectionFile': settings.ops_support_db_config_file}
            if only_if_source_updated:
                if config.get('source') != 'mysql':
                    raise SyncError('自动跟随更新仅适用于当前 MySQL 数据源。')
                try:
                    mark = mysql_source.watermark(config, cutoff)
                except mysql_source.SourceError as error:
                    raise SyncError(str(error)) from None
                data_dir = LOCAL
                metadata = read_json(data_dir / 'real-snapshot.json', {}).get('metadata', {})
                changed, check_state = should_refresh(mark, metadata, dt.datetime.fromisoformat(started))
                atomic_json(LOCAL / 'auto-check.json', {'checkedAt': now(), 'state': check_state, **mark})
                if not changed:
                    # A successful retry after a transient check failure restores a healthy status.
                    if check_state == 'unchanged':
                        saved = read_json(LOCAL / 'status.json', {})
                        healthy = {**saved, 'state': 'succeeded', 'syncedAt': metadata.get('syncedAt'),
                                   'message': '已是数据源最新版本，自动检查正常。'}
                        atomic_json(LOCAL / 'status.json', healthy)
                    return {'state': 'skipped', 'reason': check_state, 'checkedAt': now(), 'busy': False}
            phase('正在连接数据源…')
            source_metadata = None
            if config.get('source') == 'mysql':
                try:
                    raw, answer_rows, aggregate, source_metadata = mysql_source.fetch(config, cutoff, phase)
                except mysql_source.SourceError as error:
                    raise SyncError(str(error)) from None
                if only_if_source_updated and any(source_metadata.get(k) != value for k, value in mark.items()):
                    raise SyncError('读取期间数据源仍在更新，已保留上次完整数据，将在下次自动检查时重试。')
            phase('正在核对提问数量和完整性…')
            records = normalizer.normalize(raw)
            reconcile(records, aggregate)
            if source_metadata is not None:
                source_metadata.update(mysql_source.annotate(records, config))
            metadata = publish(records, checked_answers(answer_rows), len(raw), cutoff,
                               data_dir=LOCAL, source_metadata=source_metadata)
            result = {'state': 'succeeded', 'startedAt': started, 'finishedAt': now(),
                      'syncedAt': metadata['syncedAt'], 'totalQuestions': len(records),
                      'answerCount': metadata['answerCount'], 'message': '数据已更新并通过完整性核验。'}
        except Exception as error:
            result = {'state': 'failed', 'startedAt': started, 'finishedAt': now(),
                      'message': str(error) if isinstance(error, SyncError) else '数据格式或完整性校验未通过，已保留上次完整数据。'}
            if only_if_source_updated:
                atomic_json(LOCAL / 'auto-check.json', {'checkedAt': now(), 'state': 'failed'})
        finally:
            signal.alarm(0)
        if attempt:
            result['scheduleAttempt'] = attempt
        atomic_json(LOCAL / 'status.json', result)
        return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--status', action='store_true')
    parser.add_argument('--if-source-updated', action='store_true')
    args = parser.parse_args()
    result = status() if args.status else run_refresh(args.if_source_updated)
    print(json.dumps(result, ensure_ascii=False))
    sys.exit(1 if result.get('state') == 'failed' and not args.status else 0)
