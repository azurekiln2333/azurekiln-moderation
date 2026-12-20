# 图片审核：接入三家云厂商 + 审核队列图片预览

状态：执行中。计划人：Claude（集成、复核、合并）。执行：4 个 pi 工作者（`newapi/gpt-6.1-sol`，1M 上下文）。

## 1. 目标

1. `/v1/image/check` 在没有注入 `imageProvider` 时，调用控制台里选中的云厂商接口审图。
2. 支持三家：阿里云内容安全（图片审核增强版）、腾讯云图片内容安全（IMS）、网易易盾（图片检测 v5）。
3. 厂商凭据和选择存 SQLite，在控制台配置，即时生效，不改环境变量、不重启。
4. 审核队列显示图片预览（默认模糊，可切换显示）。

不做：多厂商级联/降级、重试（重试会重复计费）、异步回调、服务端代下载图片、图片上传。

## 2. 不变的规则

- 失败即人工：未配置、超时、网络错误、HTTP 非 2xx、厂商错误码、响应格式不对，一律 `decision: review` 进人工队列。
- 先审后发场景：厂商 `pass` 仍进队列（现有逻辑不变）。
- `options.imageProvider`（注入）优先于数据库配置。现有测试依赖这一点。
- 只把 `imageUrl` 和一个随机 `dataId`（`randomUUID()`）发给厂商。不发 `appId`、`userId`、`metadata`、IP。
- 凭据明文存 SQLite（与 `oidc_settings.client_secret` 相同的信任模型），不进 API 响应、审计、日志、错误信息。
- 出站请求：只走 HTTPS，`redirect: 'error'`，`AbortSignal.timeout`，响应体上限 1 MiB，不关 TLS 校验。统一用 `src/image/providers/http.js` 的 `sendRequest`。
- 测试不访问网络：一律注入 `fetch`。
- 不加新依赖。只用 Node 24 内置模块。
- 迁移：`image` 命名空间 v1 的 SQL 一个字节都不能改（有校验和）。新表放 v2。

## 3. 共享契约（已提交，冻结，工作者不得修改）

文件：`src/image/providers/catalog.js`、`http.js`、`result.js`、`index.js`。

```js
// catalog.js
PROVIDER_IDS = ['aliyun', 'tencent', 'yidun']
PROVIDERS[id] = { id, label, product, fields: [{ name, label, type: 'text'|'password'|'select',
  required, secret, pattern?, default?, options?: [[value, label]] }] }
IMAGE_CATEGORIES = ['politics','pornography','vulgar','terrorism','gambling','drugs',
  'prohibited_goods','fraud','advertising','abuse','other']
DEFAULT_TIMEOUT_MS = 6000, TIMEOUT_MIN_MS = 1000, TIMEOUT_MAX_MS = 15000

// http.js
class ProviderError extends Error { code; status; providerCode }
  // code: 'config' | 'timeout' | 'network' | 'http' | 'invalid_response' | 'provider'
sendRequest({ fetch, url, method, headers, body, timeoutMs }) -> Promise<{ status, json }>
rfc3986(value) -> string
formBody(params) -> string            // x-www-form-urlencoded, RFC 3986 编码

// result.js
buildResult({ decision, labels: [{ category, label }], provider })
  -> { decision, categories: string[], hits: [{ category, type: provider, ruleId?: label }] }

// index.js（注册表）
createProvider(id, config, deps) -> { id, check(input) }
```

每个适配器 `src/image/providers/<id>.js` 必须导出：

```js
export const id = '<id>';
export function createProvider(config, deps = {}) {
  // deps: { fetch = globalThis.fetch, now = () => new Date(), nonce, dataId, timeoutMs = DEFAULT_TIMEOUT_MS }
  return { id, async check({ appId, scene, imageUrl, userId, metadata }) { /* -> buildResult(...) */ } };
}
```

- `config` 字段名与 `catalog.js` 一致。缺必填字段时 `createProvider` 抛 `ProviderError('config', ...)`。
- `check` 只用 `imageUrl`。成功返回 `buildResult(...)`；任何失败抛 `ProviderError`，`message` 不含密钥、签名、请求体、图片 URL。
- 结论为 `pass` 时 `labels` 传空数组；`review`/`block` 时传映射后的标签。
- 时间、随机数都从 `deps` 取：`now()` 给时间戳，`nonce()` 给签名随机数，`dataId()` 给厂商 dataId（默认 `randomUUID()`），测试里可固定。
- 每个适配器另导出一个纯函数签名器（见第 6 节），供测试向量使用。

## 4. 数据（W1）

`src/image/index.js` 的 `ctx.migrate('image', [...])` 追加 version 2：

```sql
CREATE TABLE image_provider_configs (
  provider TEXT PRIMARY KEY CHECK (provider IN ('aliyun', 'tencent', 'yidun')),
  config_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE image_provider_settings (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  active_provider TEXT REFERENCES image_provider_configs(provider) ON DELETE SET NULL,
  timeout_ms INTEGER NOT NULL CHECK (timeout_ms BETWEEN 1000 AND 15000),
  updated_at TEXT NOT NULL
);
ALTER TABLE image_decisions ADD COLUMN provider TEXT;
```

凭据和设置不是保留期清理对象。

## 5. 后端（W1）

### 5.1 设置存储 `src/image/settings.js`

`initializeImageSettings(ctx, { createProvider = registry.createProvider })`，在 `image.initialize` 里发布 `ctx.imageSettings`：

```js
{
  publicView(),                               // GET 响应结构（5.3）
  saveProvider(id, values),                   // 返回单个 provider 条目；400/404
  removeProvider(id),                         // true / false
  saveSettings({ activeProvider, timeoutMs }),// 返回 publicView()；409 provider_not_configured
  resolve(),                                  // 当前启用的适配器 { id, check } 或 null
  build(id)                                   // 按已存配置构造适配器（测试按钮用）；404 未配置
}
```

- 校验：未知字段 400；`text`/`password` 按 `pattern`；`select` 只接受 `options` 里的值，缺省用 `default`；非必填 `text` 允许空串。
- 密钥字段：缺省或空串表示保留原值；首次保存必须给。
- `resolve()` 每次读库（SQLite 很便宜），按 `provider + updated_at + timeout_ms` 缓存适配器实例。
- 构造适配器时传 `deps = { fetch: ctx.imageFetch, timeoutMs }`（`ctx.imageFetch` 为 undefined 时适配器用全局 `fetch`）。
- `createApp` 新增两个选项透传到 `ctx`：`imageFetch`、`imageProviderFactory`（测试用；默认注册表 `createProvider`）。

### 5.2 `/v1/image/check` 改动（`src/image/index.js`）

- 取适配器：`ctx.imageProvider ?? ctx.imageSettings.resolve()`。
- 失败时 `providerStatus = 'failed'`，记录 `failure = error instanceof ProviderError ? error.code : 'error'`，
  并 `ctx.log.warn(JSON.stringify({ event: 'moderation.image_provider_failed', provider, code, status, providerCode }))`。
- `image_decisions.provider` 写入厂商 id（注入的 provider 写 `'custom'`，未配置写 NULL）。
- 审计 `image.check` 的 `data` 增加 `provider` 和（失败时）`failure`。只放代码，不放 message。
- 入队 payload 改为 `{ imageUrl, metadata, machine: { provider, status, decision, categories } }`
  （`decision` 为厂商原始结论，未调用或失败时为 null）。

### 5.3 管理 API（超级管理员；写操作走 CSRF）

路由写在新文件 `src/image/admin-routes.js`，导出
`registerImageSettingsRoutes(router, ctx, { requireSuper, write, audit })`；
`src/admin/index.js` 第 5.5 节在 `ctx.imageSettings` 存在时调用（独立 admin 测试夹具里不存在，路由就不挂）。

| 方法 | 路径 | 请求 | 响应 |
| --- | --- | --- | --- |
| GET | `/admin/api/settings/image` | — | 见下 |
| PUT | `/admin/api/settings/image` | `{ activeProvider: id \| null, timeoutMs? }` | GET 结构；激活未配置的厂商 409 `provider_not_configured` |
| PUT | `/admin/api/settings/image/:provider` | `{ values: { 字段: 值 } }` | 单个 provider 条目 |
| DELETE | `/admin/api/settings/image/:provider` | — | `{ deleted: true }`；未配置 404；若正在使用则自动停用 |
| POST | `/admin/api/settings/image/:provider/test` | `{ imageUrl }`（HTTPS、无凭据、≤ 2048） | `{ ok: true, provider, decision, categories, hits, latencyMs }`；失败 502 `provider_failed`，message 形如 `Image provider check failed (timeout)` 或 `(... , HTTP 403, InvalidAccessKeyId)` |

未知 `:provider` 一律 404。

GET 结构：

```json
{
  "activeProvider": "aliyun",
  "timeoutMs": 6000,
  "limits": { "timeoutMs": { "min": 1000, "max": 15000 } },
  "updatedAt": "2026-12-11T00:00:00.000Z",
  "providers": [{
    "id": "aliyun", "label": "阿里云内容安全", "product": "图片审核增强版 ImageModeration",
    "fields": [{ "name": "accessKeyId", "label": "AccessKey ID", "type": "text", "required": true, "secret": false, "pattern": "..." }],
    "configured": true, "active": true,
    "values": { "accessKeyId": "LTAI...", "region": "cn-shanghai", "service": "baselineCheck" },
    "secretsSet": ["accessKeySecret"],
    "updatedAt": "2026-12-11T00:00:00.000Z"
  }]
}
```

`values` 只含非密钥字段。没有设置行时 `activeProvider: null`、`timeoutMs: 6000`、`updatedAt: null`。

系统审计（`recordAdminAudit`，系统应用）：
`admin.image_provider.update { provider, fields: [变更的字段名] }`、`admin.image_provider.delete { provider }`、
`admin.image_settings.update { activeProvider, timeoutMs }`、`admin.image_provider.test { provider, ok, code? }`。

## 6. 三个适配器

### 6.1 阿里云（W2）`src/image/providers/aliyun.js`

- 接口：RPC 风格，`POST https://green-cip.{region}.aliyuncs.com/`，Action `ImageModeration`，Version `2022-03-02`。
- 参数（formData，放 body，`content-type: application/x-www-form-urlencoded`）：
  `Service = config.service`，`ServiceParameters = JSON.stringify({ imageUrl, dataId })`。
- 签名 ACS3-HMAC-SHA256（V3）：
  - 头：`host`、`x-acs-action`、`x-acs-version`、`x-acs-date`（UTC，`yyyy-MM-ddTHH:mm:ssZ`，无毫秒）、
    `x-acs-signature-nonce`（每次不同）、`x-acs-content-sha256`（body 的 SHA-256 小写 hex）、`content-type`。
  - CanonicalRequest = `METHOD\n/\n{CanonicalQueryString}\n{CanonicalHeaders}\n{SignedHeaders}\n{HashedPayload}`；
    CanonicalHeaders 取 `host`、`content-type` 和全部 `x-acs-*`，名字小写、按字典序、值去首尾空格，每行 `name:value\n`；
    SignedHeaders 为同序名字用 `;` 连接；查询串参数按名字排序、RFC 3986 编码。
  - StringToSign = `ACS3-HMAC-SHA256\n` + hex(SHA256(CanonicalRequest))；Signature = hex(HMAC-SHA256(secret, StringToSign))。
  - `Authorization: ACS3-HMAC-SHA256 Credential={AccessKeyId},SignedHeaders={SignedHeaders},Signature={Signature}`。
- 导出纯函数 `signAcs3({ method, host, path = '/', query = {}, headers, body, accessKeyId, accessKeySecret })`
  返回 `{ canonicalRequest, stringToSign, signature, authorization, signedHeaders }`。
- **官方测试向量（必须通过）**：AccessKeyId `YourAccessKeyId`，Secret `YourAccessKeySecret`，
  `POST`，host `ecs.cn-shanghai.aliyuncs.com`，query `ImageId=win2019_1809_x64_dtc_zh-cn_40G_alibase_20230811.vhd&RegionId=cn-shanghai`，
  body 为空，`x-acs-action: RunInstances`，`x-acs-version: 2014-05-26`，`x-acs-date: 2023-10-26T10:22:32Z`，
  `x-acs-signature-nonce: 3156853299f313e23d1673dc12e1703d`，`x-acs-content-sha256: e3b0c442...b855`（空串哈希），**无 content-type**。
  期望 hex(SHA256(CanonicalRequest)) = `7ea06492da5221eba5297e897ce16e55f964061054b7695beedaac1145b1e259`，
  Signature = `06563a9e1b43f5dfe96b81484da74bceab24a1d853912eee15083a6f0f3283c0`。
- 响应：`{ Code, Msg, RequestId, Data: { RiskLevel, Result: [{ Label, Confidence, RiskLevel }] } }`。
  - `Code !== 200` → `ProviderError('provider', ..., { providerCode: Code })`。
  - 结论：`Data.RiskLevel` 为 `high` → block，`medium` → review，`low`/`none` → pass。
    没有 `Data.RiskLevel` 时取 `Result[].RiskLevel` 的最高级；再没有时：有非 `nonLabel` 标签且 Confidence ≥ 90 → block，有非 `nonLabel` 标签 → review，否则 pass。
  - 标签映射（按前缀/包含，忽略 `nonLabel`）：`pornographic`/`sexual` → pornography；`sexy`/`vulgar` → vulgar；
    `political`/`politics`/`flag`/`leader` → politics；`violent`/`bloody`/`terror` → terrorism；`gamble` → gambling；
    `drug` → drugs；`contraband`/`weapon`/`prohibited` → prohibited_goods；`fraud` → fraud；
    `ad_`/`ad`(整词)/`qrcode`/`logo` → advertising；`abuse`/`insult` → abuse；其余 → other。`hits[].ruleId` 放原始 Label。

### 6.2 腾讯云（W3）`src/image/providers/tencent.js`

- 接口：`POST https://ims.tencentcloudapi.com/`，Service `ims`，Action `ImageModeration`，Version `2020-12-29`，Region 头 `X-TC-Region: config.region`。
- Body（JSON）：`{ "DataId": dataId, "FileUrl": imageUrl }`，`config.bizType` 非空时加 `"BizType"`。
- 签名 TC3-HMAC-SHA256：
  - 头：`Authorization`、`Content-Type: application/json; charset=utf-8`、`Host`、`X-TC-Action`、`X-TC-Timestamp`（秒）、`X-TC-Version`、`X-TC-Region`。
  - CanonicalRequest = `POST\n/\n\ncontent-type:application/json; charset=utf-8\nhost:{host}\nx-tc-action:{action 小写}\n\ncontent-type;host;x-tc-action\n{hex(SHA256(payload))}`。
  - CredentialScope = `{UTC 日期 yyyy-MM-dd}/{service}/tc3_request`；StringToSign = `TC3-HMAC-SHA256\n{timestamp}\n{scope}\n{hex(SHA256(CanonicalRequest))}`。
  - kDate = HMAC(`'TC3' + SecretKey`, date)；kService = HMAC(kDate, service)；kSigning = HMAC(kService, `'tc3_request'`)；Signature = hex(HMAC(kSigning, StringToSign))。
  - `Authorization: TC3-HMAC-SHA256 Credential={SecretId}/{scope}, SignedHeaders=content-type;host;x-tc-action, Signature={sig}`（逗号后有空格）。
- 导出纯函数 `signTc3({ secretId, secretKey, service, host, action, timestamp, payload })`
  返回 `{ canonicalRequest, stringToSign, signature, authorization }`。
- **测试向量（必须通过）**：service `cvm`，host `cvm.tencentcloudapi.com`，action `DescribeInstances`，timestamp `1551113065`，
  payload 为下面这串原文（`未命名` 是 JSON 转义，原样保留，不要解码）：
  `{"Limit": 1, "Filters": [{"Values": ["未命名"], "Name": "instance-name"}]}`。
  期望 payload 哈希 `35e9c5b0e3ae67532d3c9f17ead6c90222632e5b1ff7f6e89887f1398934f064`，
  hex(SHA256(CanonicalRequest)) = `7019a55be8395899b900fb5564e4200d984910f34794a27cb3fb7d10ff6a1e84`（腾讯官方文档值）；
  用腾讯官方 TC3-HMAC-SHA256 Node 签名文档中的示例占位 SecretId / SecretKey 时
  Signature = `644be983de9a8a3f00db8eadaba61467c3b429e2215758ba897b738ca469fd26`（腾讯官方 Node 签名示例算出）。
- 响应：`{ Response: { Suggestion, Label, SubLabel, Score, LabelResults: [{ Scene, Suggestion, Label, SubLabel, Score }], RequestId, Error? } }`。
  - 有 `Response.Error` → `ProviderError('provider', ..., { providerCode: Error.Code })`。
  - 结论：`Suggestion` `Block`/`Review`/`Pass` → block/review/pass，其他值 → `ProviderError('invalid_response')`。
  - 标签：顶层 Label（非 `Normal`）加上 `LabelResults` 里 `Suggestion !== 'Pass'` 的条目。
    映射：`Porn` → pornography；`Sexy` → vulgar；`Polity` → politics；`Terror` → terrorism；`Illegal` → prohibited_goods；
    `Ad` → advertising；`Abuse` → abuse；其余 → other。`ruleId` 为 `Label` 或 `Label:SubLabel`。

### 6.3 网易易盾（W3）`src/image/providers/yidun.js`

- 接口：`POST https://as.dun.163.com/v5/image/check`，`Content-Type: application/x-www-form-urlencoded`。
- 参数：`secretId`、`businessId`、`version = 'v5.1'`、`timestamp`（毫秒字符串）、`nonce`（随机正整数字符串）、
  `images = JSON.stringify([{ name: dataId, type: 1, data: imageUrl }])`、`signature`。不传 `signatureMethod`（默认 MD5）。
- 签名：除 `signature` 外全部参数按名字排序，拼接 `name + value`，末尾追加 SecretKey，取 MD5 小写 hex。
- 导出纯函数 `signYidun(params, secretKey) -> string`。
- **回归向量**：`{ secretId: 'sid0000000000001', businessId: 'bid0000000000001', version: 'v5.1', timestamp: '1765400000000', nonce: '12345678', images: '[{"name":"req-1","type":1,"data":"https://img.example.cn/a.png"}]' }`
  + SecretKey `secretkey000001` → `2638bf37ad0255c628632c53a0509b20`。
- 响应：`{ code, msg, result: [{ antispam: { taskId, status, suggestion, labels: [{ label, level, rate, subLabels: [{ subLabel }] }], failureReason } }] }`。
  - `code !== 200` → `ProviderError('provider', ..., { providerCode: code })`。
  - `result[0].antispam` 缺失 → `invalid_response`；`status === 3` → `ProviderError('provider', ..., { providerCode: failureReason })`；`status !== 2` → `invalid_response`。
  - 结论：`suggestion` 0 → pass，1 → review，2 → block。
  - 映射：100 → pornography；110 → vulgar；200/210/260 → advertising；300 → terrorism；400 → prohibited_goods；
    500 → politics；600 → abuse；其余（700/800/900/1100…）→ other。`ruleId` 为 `"100"` 或 `"100:100001"`。

## 7. 前端（W4）

- `src/admin-ui/index.js`：CSP 改为 `img-src 'self' data: https:`。
- `public/admin/js/api.js`：`getImageSettings()`、`setImageSettings(body)`、`saveImageProvider(id, values)`、
  `deleteImageProvider(id)`、`testImageProvider(id, imageUrl)`，ENDPOINTS 同步加路径。
- 新页面 `public/admin/js/views/image-providers.js`，路由 `/image-providers`，标题「图片审核服务」，归入「系统与权限」，仅超级管理员
  （`main.js` 的 `pages` 和 `SUPER_PAGES`、`index.html` 的 `#nav-group-system` 加导航项；`dom.js` 加一个 `image` 图标，风格与现有图标一致）。
  - 页头只有标题。
  - 卡片「当前接口」：使用的服务（`未启用（全部人工审核）` + 已配置的厂商；未配置的显示但禁用）、超时（秒，1–15）、保存。
    超时字段提示一句：超时或调用失败的图片进入人工审核队列。
  - 卡片「服务商」：表格列 服务商 / 产品 / 状态（使用中、已配置、未配置）/ 更新时间 / 操作（配置、测试、删除）。
    「配置」打开对话框，按 `fields` 生成表单；密钥字段 `type=password autocomplete=new-password`，已保存时占位符「已保存，留空则不修改」。
    「测试」打开对话框，输入图片 HTTPS 地址，按钮文字「调用测试（计费 1 次）」，结果显示结论徽标、分类、耗时；失败显示错误。
    「删除」用 `confirmDialog`。
- `public/admin/js/views/reviews.js`：
  - 列表加「预览」列：`kind === 'image'` 且 `payload.imageUrl` 是合法 https URL 时显示 44×44 缩略图，否则「—」。
  - 详情：图片预览（最大高 360px，`object-fit: contain`），「打开原图」链接（`target=_blank rel="noopener noreferrer" referrerpolicy=no-referrer`）。
  - 所有 `<img>`：`referrerpolicy="no-referrer"`、`loading="lazy"`、`decoding="async"`、`alt="待审图片"`；加载失败替换为文字「图片无法加载」。
  - 默认模糊（`filter: blur(...)`，容器 `overflow: hidden`）。页头动作按钮「显示图片」/「模糊图片」切换全部，状态存
    `localStorage['azurcible.reviews.reveal']`（读写包 try/catch）。
  - 详情 `dl` 加一行「机审」：`payload.machine` 的厂商名、状态（通过 / 需复核 / 拦截 / 调用失败 / 未配置）、分类徽标。
- `admin.css`：用现有令牌；圆角一律 `var(--radius)`（8px）；不加阴影、渐变。
- 文案：标签用名词或动宾短语；不加页面描述、不加状态话术。

## 8. 分工（文件所有权，互不重叠）

| 工作者 | 分支 | 拥有的文件 |
| --- | --- | --- |
| W1 核心 | `img/w1-core` | `src/image/index.js`、`src/image/settings.js`（新）、`src/image/admin-routes.js`（新）、`src/app.js`、`src/admin/index.js`、`test/ext/image-settings.test.js`（新）、`README.md`（图片相关段落）、`.trellis/spec/backend/moderation-contract.md` |
| W2 阿里云 | `img/w2-aliyun` | `src/image/providers/aliyun.js`、`test/ext/image-aliyun.test.js`（新） |
| W3 腾讯云 + 易盾 | `img/w3-tencent-yidun` | `src/image/providers/tencent.js`、`src/image/providers/yidun.js`、`test/ext/image-tencent.test.js`（新）、`test/ext/image-yidun.test.js`（新） |
| W4 前端 | `img/w4-ui` | `public/admin/**`、`src/admin-ui/index.js`、`test/ext/admin-ui.test.js` |

第 3 节的共享文件谁都不改；发现问题写进最终报告，由 Claude 处理。

## 9. 测试要求

- 适配器（W2/W3）：签名向量；请求的 URL、方法、头、body；`redirect: 'error'`；pass/review/block 三种结论与分类映射；
  厂商错误码、HTTP 4xx/5xx、非 JSON、超时（假 fetch 监听 `signal` 或直接抛 `TimeoutError`）都抛对应 `ProviderError.code`；
  错误信息和 `hits` 里不出现密钥、签名、图片 URL；缺配置时 `createProvider` 抛 `config`。
- W1：迁移可重复执行；设置 CRUD 与校验；密钥不回显（GET 响应、审计表、日志里都搜不到密钥原文）；
  激活未配置厂商 409；删除使用中厂商后 `activeProvider` 变 null；viewer/admin 角色 403、无 CSRF 403；
  `/v1/image/check` 用假工厂走通 pass/block/review/抛错，并核对 `image_decisions.provider`、审计 `provider`/`failure`、队列 payload 的 `machine`；
  注入的 `imageProvider` 仍优先；测试按钮成功/失败两条路径。
- W4 前端：CSP 断言更新；新视图文件可被静态服务；现有 admin-ui 测试保持通过。
- 每个工作者结束前：`npm run lint`、自己的测试文件、全量 `npm test` 都通过（全量里只允许已有的 5 个 compose 跳过）。

## 10. 集成（Claude）

1. 按 W1 → W2 → W3 → W4 合并到 `main`，解决冲突。
2. 全量 `npm run lint`、`npm test`。
3. 本地起服务，用浏览器截图核对新页面和审核队列预览。
4. 写 `RESULT.md`。推送（等于生产发布）前先问用户。

## 11. 价格（2026-12-11 查官网，标准价，不含折扣）

| 厂商 | 按量价 | 资源包 | 免费额度 | 来源 |
| --- | --- | --- | --- | --- |
| 阿里云 | `baselineCheck` 15 元/万次；专业版、头像、帖子、营销等 30 元/万次；大模型 45 元/万次 | 另购，按抵扣系数扣量 | 计费页未写 | [图片审核增强版计费说明](https://help.aliyun.com/document_detail/467826.html) |
| 腾讯云 | 25 元/万张（后付费日结） | 180 万张 4,000 元（22.2 元/万）；720 万 14,000（19.4）；3,600 万 63,000（17.5）；1.8 亿 225,000（12.5）；3.6 亿 360,000（10） | 新用户 15 天 3,000 张 | [图片内容安全计费概述](https://cloud.tencent.com/document/product/1125/37108) |
| 网易易盾 | 不公开（登录或找商务） | 入门版 A 34 万次/3 个月起；按「检测量 × 场景系数」扣量，色情/暴恐/广告各 0.4、涉政标准 0.6、违禁标准 0.2，多场景相加 | 需申请 | [机审价格](https://dun.163.com/price/antispam)、[系数说明](https://support.dun.163.com/documents/342391993169793024?docId=342393266455629824) |

结论：中小量用阿里云 `baselineCheck` 最便宜（每万张 15 元，比腾讯按量便宜 40%）。腾讯要一次买 1.8 亿张包（22.5 万元）单价才低于阿里云。
易盾没有公开价，没法直接比。
