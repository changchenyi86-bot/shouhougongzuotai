"""Overlay database contacts on the existing customer snapshot, without writes."""
import re

EMPTY = {'未知', '无', '暂无', '待补充', '待确认', '-', '--', '.', '。'}
METHOD = re.compile(r'微信|企微|电话|手机|联系方式|钉钉|飞书|邮箱|微信群|(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)0\d{9,11}(?!\d)')
PHONE = re.compile(r'(?<!\d)(?:1[3-9]\d{9}|0\d{9,11})(?!\d)')
EXCLUDED_OWNERS = {'易永洁', '王李兵', '王礼斌'}

class ContactError(Exception):
    pass

def valid(value):
    value = str(value or '').strip()
    return bool(value) and value not in EMPTY and not re.match(r'^https?://', value, re.I)

def contact_segments(value):
    value = str(value or '').strip()
    value = re.sub(r'(?:^|[；;])\s*表格\s*[：:][^；;]*', '', value).strip('；; ')
    segments, current, depth = [], [], 0
    for ch in value:
        if ch in '（(': depth += 1
        elif ch in '）)' and depth: depth -= 1
        if ch in '；;' and not depth:
            segments.append(''.join(current)); current = []
        else: current.append(ch)
    segments.append(''.join(current))
    return [segment.strip() for segment in segments if segment.strip()]

def split_contact(value):
    """Split recognizable methods from the database's mixed free-text field.

    Unrecognized text is retained with the contact rather than discarded.
    Parentheses may be nested, so extract balanced outer groups instead of
    matching them with a flat regular expression.
    """
    value = str(value or '').strip()
    # Old merge annotations are not authoritative database contact data.
    value = re.sub(r'(?:^|[；;])\s*表格\s*[：:][^；;]*', '', value).strip('；; ')
    if not valid(value) or re.match(r'^无[（(]', value): return '', ''
    names, methods = [], []
    for segment in contact_segments(value):
        segment = segment.strip()
        if not segment: continue
        remainder, i = [], 0
        while i < len(segment):
            if segment[i] not in '（(': remainder.append(segment[i]); i += 1; continue
            start, depth = i, 1; i += 1
            while i < len(segment) and depth:
                if segment[i] in '（(': depth += 1
                elif segment[i] in '）)': depth -= 1
                i += 1
            part = segment[start:i]
            if depth == 0 and METHOD.search(part): methods.append(part[1:-1].strip())
            else: remainder.append(part)
        text = ''.join(remainder).strip()
        stripped = re.sub(r'^【[^】]+】\s*', '', text)
        if METHOD.match(stripped):
            methods.append(stripped)
        elif re.search(r'[：:]', text) and METHOD.search(text.split('：',1)[-1].split(':',1)[-1]):
            left, right = re.split(r'[：:]', text, maxsplit=1)
            if left.strip(): names.append(left.strip())
            if right.strip(): methods.append(right.strip())
        elif text: names.append(text)
    def unique(parts):
        return list(dict.fromkeys(part for part in parts if part))
    cleaned_names = []
    for part in names:
        part = re.sub(r'【BI】\s*', '', part, flags=re.I).strip()
        # Explicit nicknames or mixed notes are not verified person names.
        if re.search(r'[（(][^（）()]*昵称[^（）()]*[）)]', part) or re.search(r'[：:]', part):
            continue
        part = re.sub(r'[（(][^（）()]*[）)]', '', part).strip()
        if valid(part): cleaned_names.append(part)
    cleaned_methods = []
    for part in methods:
        # 微信/企微号可能恰好是数字，不能把它误判成电话。
        if re.search(r'微信|企微', part):
            if not re.fullmatch(r'(?:企业微信|微信|企微)(?:号|名)?\s*[：:]\s*[.。\-]+', part):
                cleaned_methods.append('微信')
        else:
            compact = re.sub(r'[\s\-（）()]', '', part)
            cleaned_methods.extend(m.group() for m in PHONE.finditer(compact))
    return '；'.join(unique(cleaned_names)), '；'.join(unique(cleaned_methods))

def team_contacts(value):
    """The user confirmed that contacts without a BI marker belong to 中台."""
    results = []
    for segment in contact_segments(value):
        team = 'BI' if re.search(r'【\s*BI\s*】', segment, re.I) else '中台'
        text = re.sub(r'【\s*(?:BI|BD|中台|平台)\s*】', '', segment, flags=re.I).strip()
        name, method = split_contact(text)
        if name or method:
            item = {'team': team, 'contact': name, 'method': method}
            if item not in results: results.append(item)
    return results

