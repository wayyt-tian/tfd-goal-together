#!/usr/bin/env python3
"""用 Python 标准库读取飞书通讯录导出的 XLSX（不依赖第三方包）。

默认严格模式兼容 CLI 初始化契约；传入 --flexible 时支持飞书导出的多级组织（最高 5 级部门）、
未填手机号成员、多部门主部门提取、按姓名/ID/手机号匹配直属上级、部门负责人及离职/停用状态识别。
输出 JSON 只交给 import-contacts.cjs / directory.cjs 使用，不要把输出保存或转发。
"""
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

NS = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}

HEADER_ALIASES = {
    'userId': ('用户 ID', '用户ID', '员工 ID', '员工ID', '成员 ID', '成员ID', 'User ID'),
    'name': ('姓名', '成员姓名', '员工姓名', 'Name'),
    'phone': ('联系手机', '手机号', '手机号码', '手机', 'Mobile'),
    'countryCode': ('国际电话区号', '手机区号', '区号'),
    'department': ('部门', '所属部门', 'Department'),
    'deptLeader': ('是否部门负责人', '是否是部门负责人', '部门负责人'),
    'manager': ('直属上级', '上级', '汇报对象', 'Manager'),
    'status': ('账号状态', '员工状态', '在职状态', '成员状态'),
    'title': ('职位', '职务', '岗位', 'Job Title'),
}

ACTIVE_STATUSES = {'', '正常', '已激活', '未激活', '在职', '正式', '试用', '待入职', '实习'}
INACTIVE_STATUSES = {'已停用', '停用', '已离职', '离职', '冻结', '已注销', '注销'}


def clean_header(raw):
    return re.sub(r'^[\*\s\ufeff]+|[\s\ufeff]+$', '', raw or '')


def match_headers(cells):
    normalized = {clean_header(v): col for col, v in cells.items() if clean_header(v)}
    mapped = {}
    for canonical, aliases in HEADER_ALIASES.items():
        for alias in aliases:
            if alias in normalized:
                mapped[canonical] = normalized[alias]
                break
            compact = alias.replace(' ', '')
            for key, col in normalized.items():
                if key.replace(' ', '') == compact:
                    mapped[canonical] = col
                    break
            if canonical in mapped:
                break
    if 'name' in mapped and 'department' in mapped and ('userId' in mapped or 'phone' in mapped):
        return mapped
    return None


def parse_phone(raw_phone, raw_code, flexible, row_num):
    raw = re.sub(r'[\s\-\u200b\ufeff]', '', raw_phone or '')
    if not raw:
        if flexible:
            return None
        raise ValueError(f"第 {row_num} 行手机号格式不正确。")
    code = re.sub(r'[\s\-]', '', raw_code or '')
    if code and code not in ('+86', '86', '0086'):
        raise ValueError(f"第 {row_num} 行暂仅支持中国大陆（+86）11 位手机号，其他地区号码可先留空后由管理员手工维护。")
    for prefix in ('+86', '0086'):
        if raw.startswith(prefix):
            raw = raw[len(prefix):]
    if len(raw) == 13 and raw.startswith('861'):
        raw = raw[2:]
    if re.fullmatch(r'1[3-9]\d{9}', raw):
        return raw
    raise ValueError(f"第 {row_num} 行手机号格式不正确。")


def parse_manager(raw_manager, flexible, row_num):
    text = (raw_manager or '').strip()
    if not text:
        return None, None, None
    phone_match = re.search(r'(?:\+?86[\s\-]?)?(1[3-9]\d{9})', re.sub(r'[\s\-]', '', text))
    if phone_match:
        return phone_match.group(1), None, None
    if not flexible:
        raise ValueError(f"第 {row_num} 行直属上级无法按手机号匹配。")
    id_match = re.search(r'\(([A-Za-z0-9_\-]{3,64})\)$', text)
    mgr_id = id_match.group(1) if id_match else (text if re.fullmatch(r'[A-Za-z0-9_\-]{3,64}', text) else None)
    cleaned_name = re.sub(r'\([^)]*\)$', '', text).strip()
    names = [n.strip() for n in cleaned_name.split('|') if n.strip()]
    mgr_name = names[0] if names else cleaned_name
    return None, mgr_id, (mgr_name or None)


def parse_dept_leader(raw_val, primary_dept_path):
    val = (raw_val or '').strip()
    if not val or val in ('否', '0', 'false', 'False', 'FALSE', '无'):
        return False
    if val in ('是', '1', 'true', 'True', 'TRUE', '负责人'):
        return True
    parts = [p.strip() for p in re.split(r'[,，;；\n]+', val) if p.strip()]
    target = '/'.join(primary_dept_path)
    leaf = primary_dept_path[-1] if primary_dept_path else ''
    return any(p == target or p.endswith('/' + target) or (leaf and p.endswith('/' + leaf)) or p == leaf for p in parts)


def read_contacts(filename, flexible=False):
    with zipfile.ZipFile(filename) as workbook:
        if len(workbook.infolist()) > 2000 or sum(i.file_size for i in workbook.infolist()) > 20 * 1024 * 1024:
            raise ValueError('工作簿解压后过大，请精简至 500 位以内。')
        shared = []
        if 'xl/sharedStrings.xml' in workbook.namelist():
            shared = [''.join(item.itertext()) for item in ET.fromstring(workbook.read('xl/sharedStrings.xml')).findall('s:si', NS)]
        sheets = [name for name in workbook.namelist() if re.fullmatch(r'xl/worksheets/sheet\d+\.xml', name)]
        for sheet in sorted(sheets):
            headers = None
            contacts = []
            for row in ET.fromstring(workbook.read(sheet)).findall('s:sheetData/s:row', NS):
                cells = {}
                for cell in row.findall('s:c', NS):
                    column = re.match(r'[A-Z]+', cell.attrib['r']).group()
                    value = cell.find('s:v', NS)
                    text = (value.text or '') if value is not None else ''
                    if cell.attrib.get('t') == 's':
                        text = shared[int(text)]
                    elif cell.attrib.get('t') == 'inlineStr':
                        text = ''.join(cell.find('s:is', NS).itertext())
                    cells[column] = text.strip()
                if not flexible:
                    if {'用户 ID', '姓名', '联系手机', '部门'}.issubset(cells.values()):
                        headers = {value: column for column, value in cells.items() if value}
                        continue
                    if not headers:
                        continue
                    get = lambda key: cells.get(headers.get(key), '')
                    if not get('姓名'):
                        continue
                    row_num = int(row.attrib['r'])
                    if ',' in get('部门') or '，' in get('部门'):
                        raise ValueError(f"第 {row_num} 行包含多个所属部门，请先明确主部门。")
                    parts = [part.strip() for part in get('部门').split('/') if part.strip()]
                    if not parts or len(parts) > 3:
                        raise ValueError(f"第 {row_num} 行的组织需为公司及最多两级部门。")
                    phone = parse_phone(get('联系手机'), '', False, row_num)
                    names = [name.strip() for name in get('姓名').split('|') if name.strip()]
                    manager_phone, _, _ = parse_manager(get('直属上级'), False, row_num)
                    if get('账号状态') not in ('', '正常'):
                        raise ValueError(f"第 {row_num} 行账号状态需要单独处理。")
                    title = (get('职位') or get('职务'))[:40]
                    if len(contacts) >= 500:
                        raise ValueError('一次导入最多 500 位成员。')
                    contacts.append({
                        'sourceId': get('用户 ID'),
                        'sourceRow': row_num,
                        'name': names[0],
                        'alternateNames': names[1:],
                        'phone': phone,
                        'company': parts[0],
                        'departments': parts[1:],
                        'extraDepartments': [],
                        'managerPhone': manager_phone,
                        'managerSourceId': None,
                        'managerName': None,
                        'isDeptLeader': False,
                        'active': True,
                        'statusLabel': get('账号状态') or '正常',
                        'title': title,
                    })
                else:
                    candidate = match_headers(cells)
                    if candidate and not headers:
                        headers = candidate
                        continue
                    if not headers:
                        continue
                    get = lambda key: cells.get(headers.get(key, ''), '')
                    raw_name = get('name')
                    if not raw_name:
                        continue
                    row_num = int(row.attrib['r'])
                    dept_raw = get('department')
                    dept_segments = [seg.strip() for seg in re.split(r'[,，;；\n]+', dept_raw) if seg.strip()]
                    if not dept_segments:
                        raise ValueError(f"第 {row_num} 行缺少所属部门。")
                    parts = [part.strip() for part in dept_segments[0].split('/') if part.strip()]
                    if not parts or len(parts) > 6:
                        raise ValueError(f"第 {row_num} 行的组织层级超出上限（支持公司及最多五级部门）。")
                    phone = parse_phone(get('phone'), get('countryCode'), True, row_num)
                    names = [name.strip() for name in raw_name.split('|') if name.strip()]
                    source_id = get('userId') or (f"phone:{phone}" if phone else f"name:{names[0]}")
                    manager_phone, manager_id, manager_name = parse_manager(get('manager'), True, row_num)
                    status_raw = get('status').strip()
                    if status_raw in ACTIVE_STATUSES:
                        is_active = True
                    elif status_raw in INACTIVE_STATUSES:
                        is_active = False
                    else:
                        raise ValueError(f"第 {row_num} 行账号状态“{status_raw}”无法识别。")
                    title = get('title')[:40]
                    if len(contacts) >= 500:
                        raise ValueError('一次导入最多 500 位成员。')
                    contacts.append({
                        'sourceId': source_id,
                        'sourceRow': row_num,
                        'name': names[0],
                        'alternateNames': names[1:],
                        'phone': phone,
                        'company': parts[0],
                        'departments': parts[1:],
                        'extraDepartments': dept_segments[1:],
                        'managerPhone': manager_phone,
                        'managerSourceId': manager_id,
                        'managerName': manager_name,
                        'isDeptLeader': parse_dept_leader(get('deptLeader'), parts[1:]),
                        'active': is_active,
                        'statusLabel': status_raw or '正常',
                        'title': title,
                    })
            if contacts:
                return contacts
    raise ValueError('未找到带有姓名、部门和用户 ID（或手机号）的通讯录工作表。' if flexible else '未找到带有用户 ID、姓名、联系手机和部门的通讯录工作表。')


if __name__ == '__main__':
    try:
        args = [a for a in sys.argv[1:] if a != '--flexible']
        is_flexible = '--flexible' in sys.argv[1:]
        print(json.dumps(read_contacts(args[0], flexible=is_flexible), ensure_ascii=False))
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
