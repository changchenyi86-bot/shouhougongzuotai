import threading
import time
from app.channels.feishu import client as clientmod


class Directory:
    def __init__(self, client=None):
        self.client = client
        self.chats = {}
        self.member_cache = {}
        self._lock = threading.RLock()

    def _client(self, chat_id):
        client = self.client or clientmod.client_for_chat(chat_id)
        if client is None:
            raise RuntimeError('飞书未配置')
        return client

    def invalidate(self, chat_id):
        with self._lock:
            self.chats.pop(chat_id, None)
            self.member_cache.pop(chat_id, None)

    def chat(self, chat_id):
        with self._lock:
            now = time.monotonic()
            entry = self.chats.get(chat_id)
            if not entry or now - entry[0] >= 600:
                data = self._client(chat_id).get_chat(chat_id)
                entry = (now, (data.get('name'), bool(data.get('external', False))))
                self.chats[chat_id] = entry
            return entry[1]

    def members(self, chat_id, member=None):
        with self._lock:
            now = time.monotonic()
            entry = self.member_cache.get(chat_id)
            if not entry or now - entry[0] >= 600 or (member and member not in entry[1] and now - entry[0] >= 60):
                entry = (now, self._client(chat_id).chat_members(chat_id))
                self.member_cache[chat_id] = entry
            return entry[1]


directory = Directory()
