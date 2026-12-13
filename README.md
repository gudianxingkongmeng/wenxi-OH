# wenxi-OH · AsterLink 在线规则组

文析助手 / AsterLink（鸿蒙版）的在线搜索规则。App **不内置**规则，
运行时从本仓库拉取，用户按需导入。

## 目录

- `rules/search-rules.json`：多站搜索规则组（16 网盘 + 2 磁力）
- `RULES.md`：**规则编写规范**——人 / AI agent 写规则先读这份
- `tools/check-rules.mjs`：规则体检脚本

## 规则格式

```json
{
  "name": "官方规则组",
  "version": "2026.12.13",
  "updatedAt": "2026-12-13",
  "rules": [ /* 规则数组，字段见 RULES.md */ ]
}
```

## 快速开始

```bash
# 体检整组规则（关键词可换）
node tools/check-rules.mjs --file rules/search-rules.json --keyword 三体 --timeout 12000

# 只体检指定规则
node tools/check-rules.mjs --file rules/search-rules.json --keyword 电影 --keep pansou_magnet,btlm
```

状态：`ok` 收录 / `warn` 选择器待修 / `unknown` 超时待复测 / `dead` 删除。

## 收录原则

1. 手机网络实测能开、能出结果（≥ 3 条）；
2. 单站 < 8 秒，不需要登录 / 验证码；
3. 优先 JSON 接口，其次 HTML；
4. 磁力链接必须原样输出 `magnet:?xt=urn:btih:...`；
5. `key` 唯一且稳定，换域名只改 `baseUrl`；
6. `kind` 必须准确：磁力站 = `magnet`，网盘站 = `disk`。

完整字段、选择器范围、模板变量、变换函数与示例：见 [RULES.md](RULES.md)。

## 更新生效

1. 修改 `rules/search-rules.json`，递增 `version` / `updatedAt`；
2. 体检通过（新增规则必须 `ok`）；
3. 提交到 `main`；
4. App → 资源搜索 →「规则」→「刷新」，新规则点「导入」。
   官方已下架的规则会从本机自动清理（只清理从本规则组导入的，手动导入的不动）。
