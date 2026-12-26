"""Build a reviewable one-time history snapshot. Does not connect to any database."""
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / 'apps/api/alembic/versions/system_update_history_20261226.json'


def classify(title):
    if any(word in title for word in ('修复', '错误', '失败', '不一致', '误隐藏', '无法', '缺失', '修正')):
        return 'bug修改'
    if any(word in title for word in ('新增', '增加', '设计', '方案', '第一阶段', '基础台账', '实现')):
        return '新增功能'
    return '功能优化'


def record(date, title, content, source, hours=None, kind='未记录'):
    scopes = []
    for label, words in [('网页后台', ('前端', '管理端', '后台', 'PC', '页面')), ('微信小程序', ('小程序',)), ('服务端', ('API', '后端', '接口', '数据库')), ('文档与运维', ('文档', '方案', '部署', '发布', '备份'))]:
        if any(word in title + content for word in words):
            scopes.append(label)
    versions = list(dict.fromkeys(re.findall(r'deploy-[a-zA-Z0-9_-]+|(?<=版本号)[0-9.]+', content)))
    return dict(id=hashlib.sha256(source.encode()).hexdigest()[:32], date=date, title=title,
                category=classify(title), version=', '.join(versions)[:200] or '原文详见内容',
                scopes_json=json.dumps(scopes or ['文档与运维'], ensure_ascii=False),
                content=content, release_status='历史记录，发布及验收状态见原文',
                effort_hours=hours, effort_kind=kind,
                source_key=hashlib.sha256(source.encode()).hexdigest(), source_label=source)


def build():
    # Skip the current batch while importing earlier records.
    source = (ROOT/'docs/CHANGELOG.md').read_text()
    entries = []
    sections = re.split(r'^## (\d{4}-\d\d-\d\d)\s*$', source, flags=re.M)
    for date, body in zip(sections[1::2], sections[2::2]):
        body = re.split(r'^## ', body, flags=re.M)[0]
        parts = re.split(r'^### (.+)$', body, flags=re.M)
        for title, content in zip(parts[1::2], parts[2::2]):
            if date > '2026-12-18':
                continue
            content = content.strip()
            # Only explicitly recorded numeric duration. Ranges and person-days stay in the text.
            match = re.search(r'(?:耗时|用时)[：: ]*(?:约)?\s*(\d+(?:\.\d+)?)\s*(分钟|小时)(?:\s*(\d+)\s*分钟)?', content)
            hours = None
            if match:
                # Preserve a compound duration such as 2小时7分钟.
                hours = round(float(match[1]) / (60 if match[2] == '分钟' else 1) + float(match[3] or 0) / 60, 2)
            elif (match := re.search(r'(?:约|共)\s*(\d+(?:\.\d+)?)\s*分钟', content.split('\n')[0])):
                hours = round(float(match[1]) / 60, 2)
            label = f'docs/CHANGELOG.md · {date} · {title}'
            kind = ('预估' if '估算' in content.split('\n')[0] or '预计' in content.split('\n')[0] else '实际记录') if hours is not None else '未记录'
            entries.append(record(date, title, content, label, hours, kind))
    earliest = min(row['date'] for row in entries)
    for path in sorted((ROOT/'docs').glob('????-??-??-*.md')):
        if path.name[:10] >= earliest:
            continue
        text = path.read_text()
        title = re.search(r'^# (.+)', text, re.M)
        if title:
            entries.append(record(path.name[:10], title[1], '历史专题汇总，日期取文件名。与后续开发或发布可能重叠，不另计工时。\n\n' + text, str(path.relative_to(ROOT))))
    assert len({row['source_key'] for row in entries}) == len(entries)
    TARGET.write_text(json.dumps(entries, ensure_ascii=False, indent=2)+'\n')
    print(f'{len(entries)} records, {sum(r["effort_hours"] is not None for r in entries)} explicit durations, {min(r["date"] for r in entries)} to {max(r["date"] for r in entries)}')


if __name__ == '__main__':
    build()
