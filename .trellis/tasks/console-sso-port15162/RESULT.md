# 端口变更、纯部署环境变量、AzureKiln OAuth2 SSO 兼容与管理后台前端重设计：完成记录

## 变更范围

1. **默认端口统一迁移至 `15162`**
   - 服务监听：`src/server.js` 默认端口 `4310` → `15162`。
   - 容器与部署：`Dockerfile`、`docker-compose.yml`、`docker-compose.build.yml`、`.env.example`、`deploy/nginx.conf.example`、`deploy/smoke.mjs`。
   - 测试与文档：`test/ext/compose.test.js`、`test/ext/admin-ui.test.js`、`test/core/admin-ui-client.test.js`、`packages/client/test/package.test.cjs`、`README.md`、`deploy/README.md`、`.trellis/spec/backend/deployment.md`。

2. **数据库存储与环境变量瘦身（仅保留部署变量）**
   - 原有核心业务数据（应用、密钥、词库、IP 规则、审核策略/队列、举报、审计、管理员、会话、OIDC 配置）已存储在 SQLite；本次新增 `migrations/004-settings-sso.sql`（同步维护 `src/admin/schema.js` 幂等 DDL）引入 `system_settings` 表及 `admin_users` / `oidc_settings` SSO 扩展字段。
   - 新增 `src/admin/settings.js` 与 `GET/PUT /admin/api/settings/system`，将原通过环境变量传入的运行参数（`publicOrigin`、`keyGraceMs`、`sessionTtlMs`、`sessionIdleMs`）全部迁移至 SQLite 持久化并由后台面板实时管理、即时生效（`csrf.js`、`sessions.js`、`index.js` 动态读取）。
   - 进程环境变量仅保留部署层参数（`HOST`、`PORT=15162`、`MODERATION_DB_PATH`、本地调试开关 `MODERATION_ADMIN_INSECURE_COOKIE`、一次性迁移兼容 `MODERATION_APPS_JSON`）。

3. **兼容 `azurekiln-oauth2` 的 SSO 单点登录**
   - 对齐 `azurekiln-oauth2` 协议：Discovery (`/.well-known/openid-configuration`) + Authorization Code + S256 PKCE + `state` + `nonce`。
   - `src/admin/oidc.js`：
     - 支持 `client_secret_basic` 与 `client_secret_post`（严格单选，符合 `azurekiln-oauth2` 校验）。
     - 当发布 `jwks_uri`（如 `/.well-known/jwks.json`）时使用 Node 原生 `node:crypto` 校验 RS256/RS384/RS512/ES256 签名，并在密钥轮换时自动刷新一次 JWKS。
     - 支持 `userinfo_endpoint` 声明补充（严格校验 `sub` 一致）、屏蔽华为占位合成邮箱 `@users.invalid` 与 `email_verified === false`。
     - 支持 `azurekiln-oauth2` 的 `roles` scope 管理员校验（`requireAdminRole`：`role === 'admin' || isAdmin === true`）。
     - 支持非回环强制 HTTPS、本机回环（`127.0.0.1` / `localhost`）允许 HTTP 便于本地对接 `http://127.0.0.1:10493`。
     - 新增 `POST /admin/api/settings/oidc/test` 端点实时探测发现文档与 JWKS。
   - `src/admin/accounts.js` 与 `src/admin/index.js`：
     - 支持管理员 `email` 与不可变 `(oidc_issuer, oidc_sub)` 绑定及解绑。
     - SSO 回调支持按 `(issuer, sub)` 精确匹配 → 已验证邮箱匹配并绑定 → 可选 JIT 自动建号（`autoProvision` + `defaultRole`）。
     - 修复原回调失败跳转至不存在 `/admin/login.html`（404）的问题，统一跳转 `/admin/#/login?error=...` 并在 `src/admin-ui/index.js` 保留 `/admin/login` 与 `/admin/login.html` 兼容重定向。
   - 新增 `GET /admin/api/dashboard`（控制台总览统计）与 `GET /admin/api/audit`（超级管理员 `_system` 审计日志），并在租户写操作中自动补全 `actorId`。

4. **管理控制台前端全新设计与契约修复（`public/admin/**` + `src/admin-ui/index.js`）**
   - 修复 `src/admin-ui/index.js` 静态资源白名单正则拦截 `js/views/*.js` 导致前端视图全部 404 的致命缺陷。
   - 保持零第三方依赖与严格 CSP（无 `unsafe-inline` / `unsafe-eval`，纯 `textContent` 防 XSS，SVG 图标通过 `createElementNS` 生成）。
   - 视觉体系「瓷与窑」（后续重设计，取代最初的深海蓝方案）：暖纸 / 炭黑底色 + 单一钴蓝主色 + 釉色状态色（青瓷绿放行、赭黄复核、朱砂拦截），登录与初始化页为深色「窑门」动画舞台（`js/stage.js`）+ 表单面板；墨黑可折叠侧边栏 + 顶栏面包屑 + 全局应用切换器 + 浅色/深色主题切换 + 账号下拉菜单 + 无障碍模态弹窗（取代原生 `prompt`/`confirm`）。
   - 修复原前端所有接口字段失配（`code` vs `token`、`newPassword` vs `password`、`result.keys`、`status` vs `enabled`、`keySummary`、`graceMs`、`super/admin/viewer`、`keywords/import` `{mode, items}`、`authConfig()` 渲染 SSO 入口、登录后刷新会话状态），新增「控制台总览」与「系统与 SSO 设置」完整页面（含一键填充 AzureKiln OAuth2 推荐配置、回调地址复制与发现端点在线探测）。

## 验证策略

- 按全局要求不在本地执行测试与构建；已补充完整自动化测试（端口 `15162`、SQLite 运行参数、AzureKiln OAuth2 RS256/JWKS/PKCE/roles/JIT 全流程、`js/views/*` 静态路由与前端 API 客户端集成），交由 GitHub Actions CI/CD（`.github/workflows/build-and-push.yml`）在推送后执行全量检查、测试与镜像构建发布。

## 发布前补充验证（2026-12-10）

- 本地执行 `npm run lint` 与 `npm test`：140 项，135 通过，5 项按设计跳过，0 失败；拆分后的第一个提交单独检出也全部通过。
- 以真实服务 + 演示数据在无头 Chrome 中逐页截图检查浅色 / 深色 / 390px 移动端。
- 镜像 `HEALTHCHECK` 改为读取 `PORT`，旧 Compose（`PORT=4310`）经 Watchtower 自动更新后仍为 healthy。
