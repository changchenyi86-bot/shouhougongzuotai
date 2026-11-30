from app.ops_repurchase import contacts


def test_mixed_formats_preserve_information():
    examples = {
        '甲（微信：昵称（机构-甲））': ('甲', '微信'),
        '甲（微信：甲）；【BI】乙（联系方式：13800138000）': ('甲；乙', '微信；13800138000'),
        '甲总：有人有个人微信；乙（微信：乙）': ('甲总；乙', '微信'),
        '【BI】联系方式：fixture': ('', ''),
        '微信：昵称': ('', '微信'),
        '【BI】甲': ('甲', ''),
        '甲（微信）；乙（微信）': ('甲；乙', '微信'),
        '甲（企微：甲）；表格：乙': ('甲', '微信'),
        '甲（微信号：13800138000）': ('甲', '微信'),
        '甲（飞书）；乙（邮箱：test@example.com）': ('甲；乙', ''),
        '甲（电话：138 0013 8000）': ('甲', '13800138000'),
        '文件助手（群昵称）（微信：文件助手）': ('', '微信'),
        '.（企微：.）': ('', ''),
        '甲（项目代号）': ('甲', ''),
        '甲项目：昵称 乙项目：名称（微信：账户）': ('', '微信'),
        '无（对接内部实施同学）': ('', ''),
    }
    for raw, expected in examples.items():
        assert contacts.split_contact(raw) == expected


def test_contacts_are_split_by_product_line_and_keep_methods_with_each_person():
    assert contacts.team_contacts('甲（企微）；【BI】乙（电话：13800138000）') == [
        {'team': '中台', 'contact': '甲', 'method': '微信'},
        {'team': 'BI', 'contact': '乙', 'method': '13800138000'},
    ]
    assert contacts.team_contacts('【BI】甲（微信）；甲（微信）') == [
        {'team': 'BI', 'contact': '甲', 'method': '微信'},
        {'team': '中台', 'contact': '甲', 'method': '微信'},
    ]
