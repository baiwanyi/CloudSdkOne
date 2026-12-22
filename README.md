# CloudBase SDK（cloudsdkone）

> 内部 SDK · Node.js ≥ 18 · 基于 `@cloudbase/js-sdk@4.1.0-beta.4`

`cloudsdkone` 是 `cloudfunctionone` 通过 pnpm workspace 引用的内部 CloudBase SDK，不作为独立产品发布。它基于官方 v4 SDK 提供六大模块门面（认证、文档数据库、实时推送、关系型数据库、云存储、AI），统一收口实例创建、参数校验与类型转出，底层完全复用官方 API 与 `{ data, error }` 契约；另提供实例管理、安全校验、通用工具、V4 云函数响应归一，以及 Node 专用 PostgreSQL 直连。

## 特性

- **六模块完整门面**：认证 / 文档数据库 / 实时推送 / 关系型 / 云存储 / AI 统一入口，方法签名与返回值沿用官方契约，不重复实现官方逻辑。
- **实例统一管理**：`CloudBaseApp.getInstance` 按配置指纹复用实例（LRU 上限 10），密钥仅存内存，配置快照一律脱敏。
- **Node 专用 PG 直连**：`cloudsdkone/modules/pg` 提供连接池、参数化 SQL、事务与治理 Store；独立于主入口，避免云函数产物拉入 `pg` 驱动。
- **安全前置校验**：路径归属、SSRF 初筛、危险操作符黑名单、写入类操作默认不重试。
- **稳定契约**：错误统一归一为 `CloudBaseSdkError` / `PgSdkError`；云函数响应固定为 V4 四字段 `{ requestId, result, code, message }`。
- **治理能力共享**：幂等、熔断、配额、失败锁定、任务锁、令牌的存储契约定义在 `cloudsdkone/contracts`，由消费方重导出，保持单一定义源。

## 安装

本项目为 `private: true` 的内部包，通过 workspace 引用，不发布到 npm：

```json
{
    "dependencies": {
        "cloudsdkone": "workspace:*"
    }
}
```

运行环境要求 Node.js ≥ 18。锁定 `@cloudbase/js-sdk@4.1.0-beta.4` —— 唯一同时具备 `rdb` / `realtime` / `ai` / `storage.from` 全部 v4 能力的版本（稳定版 4.0.0 缺少这些能力），不引入已停止维护的 `@cloudbase/node-sdk`。

## 快速开始

### 初始化

```ts
import { CloudBaseApp } from 'cloudsdkone'

const app = CloudBaseApp.getInstance({
    env: 'your-env-id',
    accessKey: 'your-publishable-key',
})
```

### 六大模块

```ts
import { AuthService, DatabaseService, RealtimeService, RdbService, BucketStorageService, AIService } from 'cloudsdkone'

// 文档数据库
const db = new DatabaseService(app)
await db.collection('notes').add({ title: 'hello' })
const { data } = await db.collection('notes').where({ status: 'active' }).get()

// 身份认证（官方 GoTrue，返回 { data, error }）
const auth = new AuthService(app)
const { error } = await auth.signInWithPassword({ email: 'a@b.com', password: '***' })

// PostgreSQL 关系型门面（走官方 PostgREST）
const rdb = new RdbService(app)
const notes = await rdb.from('notes').select('*').eq('status', 'active')

// 实时推送（Broadcast / Presence / Postgres CDC）
const realtime = new RealtimeService(app)
const channel = realtime.channel('room')
channel.on('broadcast', { event: 'cursor-pos' }, (payload) => console.log(payload))
channel.subscribe()

// 云存储（官方 V4 Bucket API，可选路径归属前缀）
const storage = new BucketStorageService(app, { bucket: 'images' })
await storage.upload('avatar.png', fileBody, { contentType: 'image/png' })

// AI（生成类错误在结果体 error 字段返回，需主动判别）
const ai = new AIService(app)
const result = await ai.generateText({ model: 'hy3', messages: [{ role: 'user', content: '你好' }] })
if (result.error) console.error(result.error)
else console.log(result.text)
```

### Node 专用 PostgreSQL 直连

```ts
import { PgSdk, sql } from 'cloudsdkone/modules/pg'

const pg = PgSdk.create({
    host: 'localhost',
    port: 5432,
    user: 'app',
    password: process.env.DB_PASSWORD,
    database: 'app',
})
try {
    const rows = await pg.query(sql`select id from users where id = ${userId}`)
} finally {
    await pg.close()
}
```

## 能力概览

| 领域            | 入口                          | 说明                                                       |
| --------------- | ----------------------------- | ---------------------------------------------------------- |
| 应用实例        | `cloudsdkone`                 | `CloudBaseApp` 单例 + LRU，配置映射与脱敏                  |
| 认证            | `AuthService`                 | 官方 GoTrue 全部登录 / 会话 / 用户 / MFA 方法              |
| 文档数据库      | `DatabaseService`             | 集合、查询、聚合、事务、操作符、校验工具                   |
| 关系型数据库    | `RdbService`                  | `app.rdb()` 表级 CRUD 与 RPC                               |
| 实时推送        | `RealtimeService`             | Broadcast / Presence / Postgres CDC                        |
| 云存储          | `BucketStorageService`        | `app.storage.from` 对象与 Bucket 管理                      |
| AI              | `AIService`                   | 生成 / 流式 / 生图 / Bot 20 个方法                         |
| 云函数          | `CloudBaseApp.callFunctionV4` | V4 四字段响应归一与判别联合                                |
| PostgreSQL 直连 | `cloudsdkone/modules/pg`      | 连接池、参数化 SQL、事务、PostgREST 风格构建器、治理 Store |
| 共享契约        | `cloudsdkone/contracts`       | 幂等 / 熔断 / 配额 / 锁定 / 令牌的存储接口                 |
| 薄适配          | `cloudsdkone`                 | 会话、上传策略、云函数选项归一                             |

## 文档导航

- [完整中文使用文档](docs/使用文档.md)：各端初始化、PostgreSQL、文档型数据库、实时推送、身份认证、云存储、云函数、云托管、AI 及其他参考，含完整示例与约束说明。
- `contracts.ts`：治理能力存储契约的单一定义源。

## 架构决策

- 六模块门面仅做实例收口、参数校验与类型转出，不重复实现官方能力；跨端适配器（uni-app / React Native）不在本包范围，由调用方自行注册后直接使用官方 SDK。
- 官方已废弃的 `collection.watch()`（`@cloudbase/realtime`）与 `app.apis`（`@cloudbase/apis`）默认不挂载，本包不封装；需要实时推送请使用 `RealtimeService`。
- 云托管等非六模块能力经 `app.raw` 调用；函数型云托管也可经 `callFunctionV4({ type: 'cloudrun', ... })` 调用。
- 密钥经配置注入、只存内存、配置快照脱敏；数据库与存储的最终权限由云端安全规则决定，本包校验只提供前置反馈。
- 写入类操作默认不重试，避免重复副作用；治理 Store 的条件更新在单条原子操作内完成，禁止先读后写。

## 开发

统一使用 pnpm：

```bash
pnpm install
pnpm run typecheck    # 类型检查
pnpm run lint         # oxlint
pnpm test             # vitest，逐项列出每个用例
pnpm run verify       # typecheck + lint + test
```

测试覆盖纯函数与各服务门面的桩测，不连接 CloudBase 或 PostgreSQL 真实环境。每次项目改动须记录到 `.codebuddy/memory/YYYY-MM-DD.md`。

## 许可证

本项目为 `cloudfunctionone` 的内部依赖，未指定开源许可证，不可对外分发。如需开源，请先确定许可证并补充 `LICENSE` 文件。
