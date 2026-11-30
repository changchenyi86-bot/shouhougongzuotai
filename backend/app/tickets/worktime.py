"""北京时间工作时长计算，不依赖数据库或服务状态。"""
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

BEIJING = ZoneInfo("Asia/Shanghai")
START = time(9)
END = time(18, 30)
DAY_SECONDS = 9.5 * 3600


def _dates(value: str | set[date]) -> set[date]:
    if isinstance(value, str):
        return {date.fromisoformat(item.strip()) for item in value.split(",") if item.strip()}
    return set(value)


def is_workday(day: date, holidays: str | set[date] = "", workdays: str | set[date] = "") -> bool:
    if day in _dates(workdays):
        return True
    return day.weekday() < 5 and day not in _dates(holidays)


def _local(value: datetime) -> datetime:
    # SQLite 测试和历史数据可能返回无时区的 UTC 值。
    return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).astimezone(BEIJING)


def add_work_seconds(start: datetime, seconds: float, holidays: str | set[date] = "",
                     workdays: str | set[date] = "") -> datetime:
    if seconds < 0:
        raise ValueError("工作时长不能为负数")
    if seconds == 0:
        return start
    local = _local(start)
    left = seconds
    while True:
        day = local.date()
        opening = datetime.combine(day, START, BEIJING)
        closing = datetime.combine(day, END, BEIJING)
        if is_workday(day, holidays, workdays) and local < closing:
            local = max(local, opening)
            available = (closing - local).total_seconds()
            if left <= available:
                return (local + timedelta(seconds=left)).astimezone(start.tzinfo or timezone.utc)
            left -= available
        local = datetime.combine(day + timedelta(days=1), START, BEIJING)


def work_seconds_between(start: datetime, end: datetime, holidays: str | set[date] = "",
                         workdays: str | set[date] = "") -> float:
    start, end = _local(start), _local(end)
    if end < start:
        return -work_seconds_between(end, start, holidays, workdays)
    total = 0.0
    day = start.date()
    while day <= end.date():
        if is_workday(day, holidays, workdays):
            opening = datetime.combine(day, START, BEIJING)
            closing = datetime.combine(day, END, BEIJING)
            total += max(0.0, (min(end, closing) - max(start, opening)).total_seconds())
        day += timedelta(days=1)
    return total
