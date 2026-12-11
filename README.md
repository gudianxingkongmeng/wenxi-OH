# wenxi-OH

文析助手 / AsterLink（鸿蒙版）的在线资源。

## 目录

- `rules/search-rules.json`：多站搜索规则组（网盘 + 磁力），App 运行时从这里拉取并作为一个规则组启用。

## 规则格式

```json
{
  "name": "官方规则组",
  "version": "2026.12.10",
  "updatedAt": "2026-12-10",
  "rules": [ /* 规则数组，字段同 App 旧版 rawfile 规则 */ ]
}
```
