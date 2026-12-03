from app.channels.base import ChannelAdapter
from app.models import Channel


def is_internal(raw, sender_id='', name=None):
    from app import colleagues
    raw = raw or {}
    if raw.get('source') == 'workbench':
        return True
    event = raw.get('event', raw)
    sender = event.get('sender') or {}
    tenant = sender.get('tenant_key')
    own = (raw.get('header') or {}).get('tenant_key')
    return bool(sender.get('sender_type') == 'app' or (tenant and own and tenant == own)
                or (sender_id and colleagues.is_colleague(Channel.FEISHU, sender_id, name)))


class FeishuAdapter(ChannelAdapter):
    channel = Channel.FEISHU

    async def parse(self, request):
        raise NotImplementedError('飞书消息通过长连接接收')

    def is_customer(self, message):
        return not is_internal(message.raw, message.sender_id, message.sender_name)

    def sender_kind(self, message):
        return 'internal' if not self.is_customer(message) else 'external'
