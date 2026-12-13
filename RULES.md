# 搜索规则编写规范（AsterLink / 文析助手）

> 这份文档的目标：**任何人或 AI agent 只读这一份，就能写出本 App 能直接执行的搜索规则**，
> 不需要看 ArkTS 源码。规则以 JSON 描述「请求 → 取列表 → 取字段」，由 App 内置的规则引擎解释执行。

- 规则文件：`rules/search-rules.json`（托管在 GitHub，App 联网拉取）
- 规则引擎实现：`harmony-app/entry/src/main/ets/services/search/rule/RuleEngine.ets`
- 配套体检脚本：`tools/check-search-rules.mjs`
- 适用版本：AsterLink 0.1.x（规则格式 v1）

---

## 1. 规则组文件

```json
{
  "version": "2026.12.13",
  "updatedAt": "2026-12-13",
  "rules": [ { /* 单条规则 */ } ]
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `version` | string | 否 | 规则组版本，随内容变更递增 |
| `updatedAt` | string | 否 | 更新日期 |
| `rules` | array | 是 | 规则数组 |

App 启动/用户点「刷新」时拉取；拉取失败继续用本机缓存。
用户点「导入」后规则写入本机并参与搜索；删除/停用后不会被自动补回。

---

## 2. 单条规则

```json
{
  "key": "pansou_magnet",
  "name": "PanSou 磁力聚合",
  "kind": "magnet",
  "baseUrl": "https://so.252035.xyz",
  "version": "1.0.0",
  "author": "asterlink",
  "category": "磁力",
  "weight": 200,
  "enabled": true,
  "tags": ["磁力", "聚合"],
  "search": { },
  "detail": { }
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `key` | string | 是 | 全局唯一，稳定不变；建议 `小写下划线`。改 key 等于新增规则 |
| `name` | string | 是 | 展示名，可带站点后缀 |
| `kind` | string | 是 | `disk`（网盘）/ `magnet`（磁力）。决定它出现在哪个分段 |
| `baseUrl` | string | 是 | 站点根地址，**不带结尾斜杠**；用于相对路径解析 |
| `version` | string | 否 | 规则自身版本 |
| `author` | string | 否 | 维护者 |
| `category` | string | 否 | 分类文案 |
| `weight` | number | 否 | 默认 100；越大越先跑、排序越靠前 |
| `enabled` | boolean | 否 | 默认 true。false 表示不默认启用 |
| `tags` | string[] | 否 | 展示标签。**磁力规则若链接不是网盘，第一枚 tag 会作为来源名** |
| `search` | object | 是 | 搜索步骤，见 §3 |
| `detail` | object | 否 | 详情步骤：把站点详情页换成真正的分享/磁力链接，见 §7 |

`kind` 决定搜索分段：磁力模式只执行 `kind=magnet` 的规则，网盘模式只执行 `kind=disk` 的规则。

---

## 3. search 步骤

```json
"search": {
  "request": { "method": "GET", "path": "/api/search?kw=${keyword}" },
  "response": { "type": "json" },
  "list": { "path": "data.merged_by_type.magnet" },
  "map": {
    "title": { "path": "note", "transform": "stripTags" },
    "detailUrl": { "path": "url" },
    "otherInfo": { "path": "datetime", "optional": true }
  },
  "itemTransform": "magnetHash",
  "stopIf": "请登录"
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `request` | object | 是 | 见 §4 |
| `response` | object | 否 | `type`: `html`(默认) / `json` / `raw`；`transform`: 对响应体做一次变换（§6） |
| `list` | object | 否 | HTML 用 `selector`；JSON 用 `path`。缺省时 HTML 把整页当一个条目 |
| `map` | object | 是 | 字段映射，见 §5 |
| `timeout` | number | 否 | 单源超时（秒，5–30）。默认 10 秒；聚合类接口可写 20–25 |
| `retryOnEmpty` | boolean | 否 | 结果为 0 条时等 0.9 秒再重试一次。聚合类接口冷缓存容易先返回空，建议开启 |
| `itemTransform` | string | 否 | 目前只支持 `magnetHash`：把链接/otherInfo 里的 40 位 hash 转成 `magnet:?xt=urn:btih:<hash>` |
| `stopIf` | string | 否 | 响应体包含该文字时视为失败（如「请登录」），放弃该源 |

### 3.1 JSON 取列表的兜底

`list.path` 为空或没取到数组时，引擎会依次尝试 `data` / `list` / `items` / `result` / `records` / `rows`。
所以大多数 JSON 接口不写 `list` 也能工作；明确写了更稳。

### 3.2 path 语法

- 点号路径：`data.list`、`data.items.0.title`
- 数字表示数组下标：`data.0.name`
- 不支持 `[*]`、`?()` 等 JMESPath 语法；需要数组就用「列表 path」取整个数组

---

## 4. request 对象

```json
"request": {
  "method": "POST",
  "path": "/api/search",
  "headers": { "content-type": "application/json", "referer": "${baseUrl}" },
  "body": { "type": "json", "data": { "q": "${keywordRaw}", "page": "${page}" } },
  "allowHttp": false
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `method` | string | 否 | `GET`（默认）/ `POST` |
| `path` | string | 是 | 以 `/` 开头时拼到 `baseUrl`；写完整 `https://...` 则直接用 |
| `headers` | object | 否 | 自定义请求头，值支持模板变量。引擎默认补 UA / Accept / Accept-Language |
| `body.type` | string | 否 | `json`（默认）/ `form` / `raw` |
| `body.data` | object | 否 | `json` 时序列化为 JSON；`form` 时拼成 `a=b&c=d`（值会 URL 编码）。值支持字符串 / 数字 / 布尔 / 数组 / 对象 |
| `body.raw` | string | 否 | 原始请求体，支持模板变量 |
| `allowHttp` | boolean | 否 | 规则需要 `http://` 时写 true（App 默认允许，保留字段兼容） |

### 模板变量

| 变量 | 含义 |
|---|---|
| `${keyword}` | **URL 编码后**的关键词，用于 query/path |
| `${keywordRaw}` | 原始关键词，用于 JSON body 或页面路径 |
| `${page}` | 页码，从 1 开始 |
| `${baseUrl}` | 当前规则的 baseUrl |
| `${detailUrl}` / `${title}` / `${pass}` / `${otherInfo}` | 仅 detail 步骤可用 |

---

## 5. map 字段与字段取值

`map` 支持这些字段（其余字段忽略）：

| 字段 | 用途 |
|---|---|
| `title` | 标题（**必填**，为空该条丢弃） |
| `detailUrl` | 结果链接（**必填**，为空该条丢弃）。可以是网盘分享页，也可以是磁力链接 |
| `pass` | 提取码 |
| `otherInfo` | 摘要/大小/时间等 |
| `image` | 封面图 |
| `tags` | 逗号分隔的标签 |
| `url` | detail 步骤返回的最终链接 |

每个字段的取值对象：

```json
"title": {
  "selector": "a.title",     // HTML
  "pick": "text",            // text | html | attr | value
  "attr": "href",            // pick=attr 时用
  "path": "note",            // JSON 取值路径
  "regex": "btih:([a-z0-9]+)",// 正则，取第 1 组
  "prefix": "magnet:?xt=urn:btih:", // 在结果前拼接
  "transform": "stripTags",  // 见 §6
  "args": ["参数1"],
  "default": "默认值",
  "optional": true
}
```

- `selector` 为 HTML 时：在「当前列表节点」内找**第一个**匹配节点。
- `pick=text` 取节点自身文本（不含子节点重复文本）；`pick=html` 取内部 HTML；`pick=attr` 取属性。
- `regex` 在取值之后执行，取第 1 个捕获组；没有捕获组时取整个匹配；不匹配则该字段为空。
- `prefix` 在 regex/transform 之后拼接；**磁力规则常用 `prefix: "magnet:?xt=urn:btih:"`**。
- `optional: true` 表示允许为空；没有 optional 且取不到值时，该字段仍为空，但只有 `title`/`detailUrl` 为空才会丢弃条目。
- `default` 在取值为空时兜底。

---

## 6. transform（变换）

| 名称 | 作用 |
|---|---|
| `trim` | 去首尾空白 |
| `collapseSpace` | 合并连续空白 |
| `stripTags` / `stripEm` | 去 HTML 标签 + 反转义 + 合并空白 |
| `htmlUnescape` | HTML 实体反转义（`&amp;` → `&`） |
| `base64Decode` / `base64UrlDecode` | Base64 解码（后者兼容 `-_`） |
| `urlResolve` | 相对地址按 baseUrl 补全 |
| `urlDecode` / `urlEncode` | URL 解码 / 编码 |
| `regex` | 用 `args[0]` 的正则提取，`args[1]` 为组号（默认 1） |
| `magnetHash` | 从文本提取 40 位/32 位 hash |
| `diskType` | 识别网盘类型 key |
| `buildDiskLink` | 按 `args`（BDY/LZY/ALY/QUARK/XL）拼分享链接 |
| `unicodeUnescape` | `\uXXXX` → 字符 |
| `hexToText` | 十六进制转文本 |
| `nicesoDecodeUrl` | 兼容 niceso/qianfan 的混淆链接 |

`args` 里的字符串同样支持模板变量，并支持 `${attr:属性名}` 取当前节点的属性。

---

## 7. detail 步骤（可选）

搜索结果常常只是站点详情页，真正链接要点进去才拿得到。

```json
"detail": {
  "request": { "method": "GET", "path": "${detailUrl}", "headers": { "referer": "${baseUrl}" } },
  "response": { "type": "html" },
  "map": {
    "url":  { "selector": "button[data-url]", "pick": "attr", "attr": "data-url" },
    "pass": { "selector": ".copy-pwd", "pick": "attr", "attr": "data-pwd", "optional": true }
  }
}
```

- 取第 1 条结果；`url` 为空时保留原链接。
- `executor: "native:<name>"` 可调用内置执行器（仅官方规则使用，第三方不要写）。
- 磁力结果一般不需要 detail：搜索结果里应直接给出 `magnet:` 链接。

---

## 8. HTML 选择器支持范围

规则引擎自带轻量选择器，**不是完整 CSS**，支持：

- 标签：`div`、`a`、`li`
- 类：`.card`、`.list-item`
- ID：`#main`
- 属性：`a[href]`、`a[href*="/hash/"]`、`a[href^="http"]`、`input[type="text"]`
- 组合：空格（后代）、`>`（子元素）、`,`（并列）
- 伪类：`:first-child`、`:last-child`、`:nth-child(n)`、`:contains(文字)`
- 通配：`*`

不支持 `:not()`、`+`、`~`、属性大小写标志等。遇到不支持的选择器请退化为更简单的选择器或改用 `regex`。

---

## 9. 行为与上限

| 项 | 值 |
|---|---|
| 并发 | 16 个源同时跑 |
| 单源超时 | 默认 10 秒；规则可用 `search.timeout` 覆盖（5–30 秒）。网络连接 3.5s / 读取 6s，失败重试 1 次 |
| 每源每页 | 规则自己控制，建议 ≤ 30 条 |
| 去重 | 按链接归一化去重（忽略协议、锚点、尾斜杠） |
| 结果排序 | 按有效性 → 网盘优先级 → 是否可解析；原始顺序只作稳定兜底 |

---

## 10. 编写原则（最重要）

1. **先验证再写规则**：用真实关键词请求一次，确认 HTTP 200 且列表里**至少 3 条**能取到 `title` + `detailUrl`。
2. **以手机网络为准**：电脑能开不代表手机能开（反之亦然）。上线前至少在 Android/HarmonyOS 真机跑一次。
3. **优先 JSON 接口**：比 HTML 稳、比 HTML 快；HTML 站改版就失效。
4. **必须快**：单站应 < 3 秒返回；超过 8 秒的站不要收录（会拖垮整轮搜索）。
   聚合类接口（一次汇总很多站）可以慢，但要显式写 `search.timeout`（20–25 秒），
   其余源仍会先返回并立即展示。
5. **不要登录、不要验证码、不要广告页**：需要登录/人机的站直接放弃。
6. **链接必须原样**：磁力链接一定写成 `magnet:?xt=urn:btih:...`，不要拼 baseUrl；引擎会保留绝对协议。
7. **key 唯一且稳定**：站点换域名可以改 `baseUrl` 但**不要改 key**，否则用户本机旧规则不会被替换。
8. **一个站一条规则**：不要把多个站的逻辑塞进一条规则；也不要一个站拆成多条。
9. **kind 准确**：磁力站必须 `kind: "magnet"`，否则会混进网盘搜索。
10. **不要收录成人站/盗版影视站聚合页/带恶意跳转的站**；不确定就不要加。

---

## 11. 体检与发布流程

```bash
# 1) 只体检规则文件（不联网也能跑，规则里写死 URL 即可）
node tools/check-search-rules.mjs --file rules/search-rules.json --keyword 三体 --timeout 12000

# 2) 只看某几条
node tools/check-search-rules.mjs --file rules/search-rules.json --keyword 电影 --keep pansou_magnet,btlm
```

判定标准：

| 状态 | 含义 | 处理 |
|---|---|---|
| `ok` | 200 且解析出结果 | 收录 |
| `warn` | 200 但没匹配到列表 | 检查选择器/path，改到 ok 或删掉 |
| `unknown` | 超时/网络错误/5xx | 真机复测；持续失败就删掉 |
| `dead` | 4xx / 证书错误 / 要求登录 / JS 反爬页 | 删除 |

发布：

1. 修改 `rules/search-rules.json`，递增 `version` / `updatedAt`；
2. 跑体检，确保新增规则 `ok`，删除的规则不再被引用；
3. 提交到 GitHub `gudianxingkongmeng/wenxi-OH` 的 `main`；
4. App → 资源搜索 →「规则」→「刷新」拉取新规则组；新规则点「导入」即生效。
   App 会同时**清理本机已下架的官方规则**（`installedFrom=web` 且不在新规则组里的），
   用户自己粘贴导入的规则不受影响。

---

## 12. 两个可直接照抄的例子

### 12.1 JSON 接口 + 磁力（PanSou 聚合）

```json
{
  "key": "pansou_magnet",
  "name": "PanSou 磁力聚合",
  "kind": "magnet",
  "baseUrl": "https://so.252035.xyz",
  "weight": 200,
  "tags": ["磁力", "聚合"],
  "search": {
    "request": {
      "method": "POST",
      "path": "/api/search",
      "headers": { "content-type": "application/json" },
      "body": {
        "type": "json",
        "data": {
          "kw": "${keywordRaw}",
          "cloud_types": ["magnet"],
          "plugins": ["clxiong", "qupansou", "pansearch"],
          "res": "merge"
        }
      }
    },
    "response": { "type": "json" },
    "timeout": 20,
    "retryOnEmpty": true,
    "list": { "path": "data.merged_by_type.magnet" },
    "map": {
      "title": { "path": "note", "transform": "stripTags" },
      "detailUrl": { "path": "url" },
      "otherInfo": { "path": "datetime", "optional": true }
    }
  }
}
```

返回片段：

```json
{ "data": { "merged_by_type": { "magnet": [
  { "url": "magnet:?xt=urn:btih:A11E...", "note": "标题[1.2G]", "datetime": "2024-11-16T00:00:00Z" }
] } } }
```

### 12.2 HTML 列表 + 磁力 hash 转换

```json
{
  "key": "btlm",
  "name": "BT联盟",
  "kind": "magnet",
  "baseUrl": "https://cdn.btlm.top:65533",
  "weight": 100,
  "tags": ["磁力"],
  "search": {
    "request": { "method": "GET", "path": "/s?word=${keyword}&page=${page}", "headers": { "referer": "${baseUrl}" } },
    "response": { "type": "html" },
    "timeout": 8,
    "list": { "selector": "ul.list-unstyled" },
    "map": {
      "title": { "selector": "a", "pick": "text" },
      "detailUrl": { "pick": "attr", "attr": "id", "prefix": "magnet:?xt=urn:btih:" },
      "otherInfo": { "selector": ".result-resource-meta-info", "pick": "text", "optional": true }
    }
  }
}
```

---

## 13. Agent 自检清单

写完后逐条确认：

- [ ] `key` 唯一、全小写、稳定
- [ ] `kind` 与站点类型一致（磁力站 = magnet）
- [ ] `baseUrl` 不带结尾 `/`
- [ ] 关键词用 `${keyword}`（query/path）或 `${keywordRaw}`（JSON body）
- [ ] `list`/`map` 能取到 `title` 与 `detailUrl`
- [ ] 磁力链接以 `magnet:?xt=urn:btih:` 开头，未被拼上 baseUrl
- [ ] `tools/check-search-rules.mjs --file` 结果为 `ok`
- [ ] 单站耗时 < 8 秒
- [ ] 不依赖登录/Cookie/验证码
- [ ] 同一站点没有重复规则；失效旧规则已删除
- [ ] 更新了规则组 `version` / `updatedAt`

---

## 14. 常见错误对照

| 现象 | 原因 | 修法 |
|---|---|---|
| `hits=0` 但 HTTP 200 | `list.selector` 不匹配 | 简化选择器；或把 `list` 去掉按单条处理 |
| 结果全是空标题 | 标题在子节点，`pick=text` 取不到 | 把 selector 指到真正含标题的节点 |
| 磁力链接变成 `https://站/magnet:?xt=...` | 规则里加了 `transform: urlResolve` 或旧引擎 | 不要对磁力链接做 urlResolve；升级到 ≥ 0.1.1 |
| HTTP 400 | JSON body 里用了 `${keyword}`（URL 编码） | body 用 `${keywordRaw}` |
| HTTP 404 | 站点路径变了 | 重新抓一次真实搜索请求的 URL |
| 一直超时 | 域名被墙/线路不同 | 换镜像域名或删掉 |
| 列表只有 1 条 | `list.selector` 只匹配到容器 | 确认选择器指向「每条结果」 |
| 中文乱码 | 站点是 GBK | 引擎按 UTF-8 解码；优先选 UTF-8 站 |
