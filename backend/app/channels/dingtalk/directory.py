import threading
import time
from app.channels.dingtalk.dws import client


class Directory:
    def __init__(self, dws=None):
        self.client = dws or client
        self.chats = {}
        self.member_cache = {}
        self._lock = threading.RLock()

    def invalidate(self, cid):
        with self._lock:
            self.chats.pop(cid, None)
            self.member_cache.pop(cid, None)

    def groups(self):
        with self._lock:
            now = time.monotonic()
            if not self.chats or now - self.chats.get('_time', 0) >= 600:
                self.chats = {x['cid']: x for x in self.client.my_groups() if x.get('cid')}
                self.chats['_time'] = now
            return {k: v for k, v in self.chats.items() if k != '_time'}

    def chat(self, cid):
        from app import db
        from app.models import DingTalkChat
        with db.SessionLocal() as s:
            chat = s.get(DingTalkChat, cid)
            if chat:
                return chat.name, chat.external
        group = self.groups().get(cid, {})
        return group.get('name'), bool(group.get('external'))

    def members(self, cid, member=None):
        with self._lock:
            now = time.monotonic()
            entry = self.member_cache.get(cid)
            if not entry or now - entry[0] >= 600 or (member and member not in entry[1] and now - entry[0] >= 60):
                entry = (now, self.client.members(cid))
                self.member_cache[cid] = entry
            return entry[1]


directory = Directory()
