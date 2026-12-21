# CloudBase SDK

CloudBase 云函数内部公共 SDK，由 `cloudfunctionone` 工程通过 pnpm workspace 以包名 `cloudsdkone` 引用，不作为独立对外产品发布。本包基于 `@cloudbase/js-sdk@4.1.0-beta.4` 做完整门面封装（该版本对齐 Web v4 文档，具备 rdb/realtime/ai/storage.from 等全部能力；Beta 属 v4 系列预发布版，稳定版 4.0.0 缺少这些能力，故暂用最新版）：六大模块（认证、文档数据库、实时推送、关系型数据库、云存储、AI）均提供门面，底层复用官方 API 与官方 `{ data, error }` 契约；另提供实例管理、安全校验、通用工具、V4 云函数响应归一与 Node 专用 PostgreSQL 直连。

六模块门面均不重复实现官方能力，只做实例收口、参数校验与类型转出；生成/订阅/ CRUD 等语义完全沿用官方文档。本包面向 Node / 云函数运行时；uni-app 与 React Native 适配器（`@cloudbase/adapter-uni-app`、`@cloudbase/adapter-rn`）不在本包范围，需要跨端时由调用方自行注册适配器后直接使用官方 SDK。官方已废弃的 `collection.watch()`（`@cloudbase/realtime`）与 `app.apis`（`@cloudbase/apis`）默认不挂载，本包不封装这两项。

治理能力（幂等、熔断、配额、失败锁定、任务锁、令牌）的存储契约定义在 `cloudsdkone/contracts`，由 `cloudfunctionone` 的 `packages/*` 重导出，保持单一定义源。

## 入口

| 入口 | 导入路径 | 运行环境 | 内容 |
|---|---|---|---|
| 主入口 | `cloudsdkone` | Node | 内核、六模块门面（认证/文档数据库/实时推送/关系型/云存储/AI）、薄适配函数、官方类型转出 |
| PG 入口 | `cloudsdkone/modules/pg` | 仅 Node | PostgreSQL 直连、连接池、SQL 构造、错误体系 |

PG 直连刻意不进主入口，避免云函数产物拉入 `pg` 驱动；关系型 SDK 门面（`RdbService`）走主入口，与直连并存。

---

## 1. 应用实例（CloudBaseApp）

```ts
import { CloudBaseApp } from 'cloudsdkone'

const app = CloudBaseApp.getInstance({
    env: 'your-env-id',
    accessKey: 'publishable-key',      // 浏览器端
})
```

### API

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `CloudBaseApp.getInstance(config)` | `config: CloudBaseConfig` | `CloudBaseApp` | 按配置指纹获取或创建实例（LRU 上限 10）；`env` 可选，Node 云函数环境省略时由 SDK 自动使用当前环境 |
| `CloudBaseApp.getMostRecentInstance()` | 无 | `CloudBaseApp \| null` | 取最近访问/创建的实例 |
| `CloudBaseApp.clearAll()` | 无 | `Promise<void>` | 销毁全部实例并清空内存凭证 |
| `app.getAuth()` | 无 | `SdkAuth` | 同步调用官方 `app.auth()` 取 Auth 实例（v4 GoTrue App） |
| `app.getDatabase(config?)` | `config?: DatabaseConfig` | `SdkDatabase` | 取底层 database 实例；`config` 支持 `{ instance?, database? }`，不传时使用默认实例/默认库 |
| `app.getStorage()` | 无 | `SdkApp['storage']` | 取底层 storage 实例 |
| `app.getRawAppSync()` | 无 | `SdkApp \| null` | 同步取底层 app，未初始化返回 `null` |
| `app.callFunctionV4(options, callback?)` | `options: Record<string, unknown>`, `callback?: (err, res) => void` | `Promise<Result<ICallFunctionResponse<T>>>` | 调用云函数并返回判别联合：成功为 `{ data: ICallFunctionResponse<T>, error: null }`（仅官方四字段 `requestId/result/code/message`，不附加非官方字段），失败为 `{ data: null, error: CloudBaseSdkError }`（携带 `code`/`message`/`requestId`）。官方按网关 statusCode 判定成败（2xx 成功，即使 result 为 null/undefined）；官方抛错（含 `throw` 模式）也收口为失败分支。`callback` 按本地 SDK 签名作为第二参数透传，`options.callback` 会被白名单过滤 |
| `app.sendTemplateNotification(params, opts?)` | `ITemplateNotifyReq`, `{ timeout?: number }?` | `Promise<ISendTemplateNotificationResult>`（`{ result?, requestId? }`） | 发送模板消息通知（Node 端），透传官方结果 |
| `app.parseContext(context)` | `context: Record<string, unknown>` | `ParseContextResult` | 解析云函数上下文（V4 字段：`memory_limit_in_mb`/`time_limit_in_ms`/`request_id`/`environ`/`function_version`/`function_name`/`namespace`）；`environment` 为对象时先序列化再交官方，官方抛错/返回非法值/未初始化均返回 `{}` |
| `app.getConfig()` | 无 | `Omit<CloudBaseConfig, 'secretId' \| 'secretKey' \| 'sessionToken' \| 'credentials' \| 'accessKey' \| 'context'>` | 取脱敏配置快照；`auth` 为浅拷贝，修改不影响内部状态 |
| `app.destroy()` | 无 | `Promise<void>` | 登出、移除全部实时频道并移出缓存；清理失败不影响销毁 |
| `app.raw` | — | `SdkApp` | 底层 app 实例，未初始化时抛错 |

### `CloudBaseConfig`

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `env` | `string` | 可选 | 环境 ID；Node.js 云函数环境下可不传，由 SDK 自动使用当前环境 |
| `accessKey` | `string` | — | Publishable Key，浏览器免密访问 |
| `secretId` / `secretKey` | `string` | — | 服务端密钥 |
| `sessionToken` | `string` | — | STS 临时凭证令牌 |
| `region` | `string` | 官方默认 | 地域 |
| `endPointMode` | `'GATEWAY' \| 'CLOUD_API'` | `'GATEWAY'` | 接入模式 |
| `authMode` | `'supabase' \| 'cloudbase'` | `'supabase'` | 认证模式；`cloudbase` 下官方默认对业务错误抛错 |
| `throw` | `boolean` | 随 `authMode` | 业务错误是否抛错；显式设置优先于 `authMode` 推导，`false` 时返回 `{code,message,requestId}` |
| `timeout` | `number` | 官方默认 | 请求超时（毫秒） |
| `lang` | `'zh-CN' \| 'en-US'` | — | 错误信息语言 |
| `persistence` | `'local' \| 'session' \| 'none'` | `'local'` | 登录态存储位置（对齐官方顶层参数默认值；本包注入内存 storage，不落盘） |
| `debug` | `boolean` | `false` | 是否打开调试日志（含 GoTrue 调试日志） |
| `useWxCloud` | `boolean` | `false` | 微信小程序 `signInWithOpenId` / `signInWithPhoneAuth` 是否经微信云开发发送请求 |
| `auth.detectSessionInUrl` | `boolean \| ((url: URL, params: Record<string, string>) => boolean)` | `true` | 从 URL 探测会话（对齐官方 v4 默认，支持函数形态） |
| `auth.persistSession` | `boolean` | 见说明 | 是否写入本地存储，显式设置后优先于 `persistence` |
| `auth.autoRefreshToken` | `boolean` | 官方默认 | 是否自动刷新令牌 |
| `auth.flowType` | `'implicit' \| 'pkce'` | 官方默认 | OAuth 流程类型 |
| `auth.emitEvent` | `boolean` | 官方默认 | 会话变化是否触发事件 |
| `credentials` | `{ privateKey, privateKeyId, envId }` | — | 自定义登录私钥，映射为官方 snake_case |
| `context` | `Record<string, unknown>` | — | 云函数免签上下文；**不入配置快照** |

凭证注入内存 storage、按环境 ID 隔离，不写 localStorage/磁盘。相同配置复用实例，指纹覆盖全部配置字段。

---

## 2. 文档数据库（DatabaseService）

```ts
import { DatabaseService } from 'cloudsdkone'

const db = new DatabaseService(app)
await db.createCollection('notes')

const items = await db.collection('notes')
    .where({ status: 'active' })
    .orderBy('createdAt', 'desc')
    .limit(20)
    .get()

await db.collection('notes').add({ title: 'hello' })
await db.collection('notes').doc('id').update({ status: 'done' })
```

`DatabaseService` 可选第二参数 `config: DatabaseConfig`（`instance?: string`、`database?: string`），透传给官方 `app.database(config)`；`CloudBaseApp.getDatabase(config?)` 同理。不传时保持默认实例与默认库，现有调用无需改动。

### 服务门面

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `new DatabaseService(app, config?)` | `app: CloudBaseApp`, `config?: DatabaseConfig` | `DatabaseService` | 创建门面；配置透传至官方 `app.database(config)` |
| `db.collection(name)` | `name: string` | `CollectionHandle` | 取集合引用；校验集合名 |
| `db.createCollection(name)` | `name: string` | `Promise<void>` | 创建集合；不支持时抛 `DB_CREATE_COLLECTION_UNAVAILABLE` |
| `db.command()` | 无 | `Chain` | 取官方 command 操作符工厂 |
| `db.compare(op, value)` | `op: QueryOperator`, `value: unknown` | `unknown` | 生成查询操作符（`eq/neq/lt/lte/gt/gte/in/nin/and/or/not/nor/exists/mod/all/elemMatch/size`） |
| `db.fieldUpdate(op, value?)` | `op: UpdateOperator`, `value?: unknown` | `unknown` | 生成更新操作符（`set/inc/mul/remove/push/pull/pop/unshift/shift/pullAll/addToSet`） |
| `db.regexp(params)` | `params: { regexp: string; options?: string }` | `unknown` | 生成正则操作符，入参对齐官方 `db.RegExp({ regexp, options })`；regexp 限 1–512 字符 |
| `db.serverDate(options?)` | `options?: { offset?: number }` | `unknown` | 生成服务端时间操作符，入参对齐官方 `db.serverDate(options)` |
| `db.geoNear(options)` | `options: GeoNearOptions` | `unknown` | 生成地理位置近邻查询 |
| `db.geoWithin(options)` | `options: GeoWithinOptions` | `unknown` | 生成地理位置范围查询 |
| `db.geoIntersects(options)` | `options: GeoIntersectsOptions` | `unknown` | 生成地理位置相交查询 |
| `db.runTransaction(handler, times?)` | `handler: (tx: TransactionScope) => Promise<T>`, `times?: number`（位置参数，对齐官方文档） | `Promise<T>` | 事务执行；默认重试 3 次；`times` 必须为非负整数 |
| `db.raw` | — | `Chain` | 底层 database 实例（惰性缓存） |

### 集合句柄（CollectionHandle）

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `col.doc(id)` | `id: DocumentId`（`string \| number`） | `DocumentHandle` | 取文档引用；支持数字与任意非空字符串 ID（拒绝 `/`、`..`、`\` 路径穿越字符） |
| `col.add(data)` | `data: Record<string, unknown> \| Array<Record<string, unknown>>` | `Promise<AddResult>` (`{ id? / ids? / insertedIds?, requestId? }`) | 对齐官方单次批量 `add`；允许携带 `_id`，禁止 `_openid` |
| `col.addAll(docs)` | `docs: Array<Record<string, unknown>>` | `Promise<AddResult>` (`{ ids: string[] }`) | 兼容批量入口，每 20 条为一批并发调用单条 `add`；**非原子**，部分失败抛 `DB_ADD_ALL_PARTIAL` 并给出已成功条数 |
| `col.where(condition?)` | `condition?: QueryCondition` | `QueryBuilder` | 创建查询，默认空条件 |
| `col.get()` | 无 | `Promise<GetResult>` (`{ data: T[], total?, requestId? }`) | 查询集合（默认 limit 100，对齐官方） |
| `col.count()` | 无 | `Promise<CountResult>` (`{ total: number }`) | 统计文档数 |
| `col.aggregate()` | 无 | `AggregatePipeline` | 创建聚合管道 |
| `col.raw` | — | `Chain` | 底层集合对象 |

### 查询构建器（QueryBuilder）

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `q.where(condition)` | `condition: QueryCondition` | `QueryBuilder` | 追加过滤条件；递归校验危险操作符与键数预算 |
| `q.orderBy(field, direction?)` | `field: string`, `direction?: 'asc' \| 'desc'` | `QueryBuilder` | 排序字段，最长 64 字符，支持 `_id` 等合法字段名 |
| `q.limit(value)` | `value: number` | `QueryBuilder` | 限制条数（默认 100，对齐官方），上限 1000 并取整；非正值抛 `DB_INVALID_LIMIT`（避免全量导出） |
| `q.skip(value)` | `value: number` | `QueryBuilder` | 跳过条数，非负整数取整后透传（官方未设上限） |
| `q.field(fields)` | `fields: Record<string, boolean \| 0 \| 1>` | `QueryBuilder` | 字段投影 |
| `q.get()` | 无 | `Promise<GetResult>` | 执行查询（可重试） |
| `q.count()` | 无 | `Promise<CountResult>` | 统计匹配数（可重试） |
| `q.update(data)` | `data: Record<string, unknown>` | `Promise<UpdateResult>` (`{ updated: number }`) | 条件更新；**不重试** |
| `q.remove()` | 无 | `Promise<RemoveResult>` (`{ deleted: number }`) | 条件删除；**不重试** |
| `q.aggregate()` | 无 | `AggregatePipeline` | 创建聚合管道 |

### 文档句柄（DocumentHandle）

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `doc.field(projection)` | `projection: Record<string, boolean \| 0 \| 1>` | `DocumentHandle` | 指定返回字段 |
| `doc.get()` | 无 | `Promise<GetResult>` | 读取文档，不存在返回空数组 |
| `doc.create(data)` | `data: Record<string, unknown>` | `Promise<unknown>` | 创建文档（事务内 `tx.collection().doc().create()` 场景，对齐官方） |
| `doc.set(data)` | `data: Record<string, unknown>` | `Promise<SetResult>` (`{ updated?, created? }`) | 覆盖写入（不存在则创建） |
| `doc.update(data)` | `data: Record<string, unknown>` | `Promise<UpdateResult>` | 局部更新 |
| `doc.remove()` | 无 | `Promise<RemoveResult>` | 删除文档 |

写入载荷统一禁止 `_openid`，更新/覆盖禁止 `_id`（`add` 除外）。

官方已废弃的 `collection.watch()` 需额外安装 `@cloudbase/realtime` 并 `registerRealtime(cloudbase)`，本门面不提供 `watch()`；需要实时推送请使用 `RealtimeService`（Broadcast / Presence / Postgres CDC）。

### 聚合管道（AggregatePipeline）

`match` / `group` / `sort` / `project` / `limit` / `skip` / `lookup` / `unwind` / `addFields` / `count` / `replaceRoot` / `geoNear` / `bucket` / `bucketAuto` / `sample` / `sortByCount` 均返回 `AggregatePipeline` 以支持链式调用；聚合阶段只做结构预算校验（深度 ≤ 10、单层键 ≤ 100、整树键 ≤ 500、数组长度 ≤ 1000），不套用查询操作符黑名单。

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `pipe.end<T>()` | 无 | `Promise<AggregateResult<T>>` (`{ data: T[], requestId?: string }`) | 执行聚合管道（可重试） |
| `pipe.raw` | — | `Chain` | 底层聚合对象 |

### 事务上下文（TransactionScope）

仅在 `runTransaction` 回调内有效，回调结束后自动失效；回调外调用 `collection()` 抛 `DB_TRANSACTION_INVALID`。

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `tx.collection(name)` | `name: string` | `CollectionHandle` | 取事务内集合引用 |
| `tx.commit()` | 无 | `Promise<void>` | 显式提交（不调用时由 SDK 自动提交） |
| `tx.rollback(reason?)` | `reason?: unknown` | `Promise<void>` | 显式回滚 |

### 校验工具

从 SDK 主入口（`cloudsdkone`）直接导入：`validateCollectionName(name)`、`validateDocId(id)`、`validateFilter(filter)`、`validateAggregateStructure(value)`、`validateWriteData(data, { allowId? })`、`validateProjection(projection)`、`validateOrderBy(field)`、`sanitizeLimit(limit)`、`sanitizeSkip(skip)`。全部为纯函数，校验失败抛 `CloudBaseSdkError`。官方 `db.command` 表达式带自定义原型，过滤校验将其视为不可拆分的叶子值，不误拒 `db.RegExp` 等合法操作符对象。

数据库响应若顶层含非空业务 `code`（如 `PERMISSION_DENIED`、`INVALID_PARAM`、`NETWORK_ERROR`）或非空 `error` 字段，读写与聚合执行统一抛出 `CloudBaseSdkError`（携带 `code`/`message`/`requestId`），不会归一为“空结果成功”。

---

## 3. 内核工具（core）

### 微信小程序调用上下文

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `getWechatMiniContext(context?)` | `context?: unknown`（云函数入口第二个参数） | `WechatMiniContext`（`openId` / `appId` / `unionId`） | 调用官方 `getCloudbaseContext` 合并 `process.env` 与 `context.environment/environ`，只读取 `WX_OPENID` / `WX_APPID` / `WX_UNIONID`；缺失或非字符串字段为空串 |

仅 `wx.cloud.callFunction` 等注入 `WX_*` 上下文的调用有效；不读取密钥类变量、不写日志。业务在 `createScope(seed, runtimeContext)` 中调用它把身份写入作用域：

```ts
import { getWechatMiniContext } from 'cloudsdkone'

createScope: (seed, runtimeContext) => ({
    ...createBaseScope(seed),
    ...getWechatMiniContext(runtimeContext),
})
```

### 错误与重试

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `CloudBaseSdkError.from(error, options?)` | `error: unknown`, `options?: { isProduction?: boolean }` | `CloudBaseSdkError` | 把任意错误归一；`code`/`category`/`message` 稳定 |
| `error.toJSON()` | 无 | `CloudBaseErrorResponse` | 生产环境泛化 `message` 并剔除堆栈与明细 |
| `CloudBaseSdkError.is(error)` | `error: unknown` | `boolean` | 类型守卫 |
| `getSafeErrorMessage(error, isProduction)` | `error: unknown`, `isProduction: boolean` | `string` | 取对外安全文案；生产固定为「服务器内部错误」 |
| `isNotFoundErrorCode(error)` | `error: unknown` | `boolean` | 判断是否资源不存在 |
| `isRetryable(error)` | `error: unknown` | `boolean` | 判断是否 network/system 类或瞬时连接错误 |
| `withRetry(fn, options?)` | `fn: () => Promise<T>`, `options?: RetryOptions` | `Promise<T>` | 指数退避重试；默认重试 3 次（共 4 次尝试） |

`RetryOptions`：`maxRetries`（默认 3）、`initialDelayMs`（200）、`maxDelayMs`（10000）、`shouldRetry`、`totalTimeoutMs`、`signal`。官方请求层已有 `retryOptions`，避免与官方重试叠加。

### URL 与脱敏

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `validateUrl(url)` | `url: string` | `void` | 仅允许公网 http/https 的 80/443 端口；拒绝内网 IP（含 IPv6 CIDR、NAT64）、userinfo 与尾部点域名。**仅做字符串层初筛，真实请求路径须复核解析后的 IP** |
| `sanitizeHeaders(headers)` | `Record<string, string \| string[] \| undefined>` | 同类型 | 敏感头掩码；保持数组形状 |
| `sanitizeSecret(secret)` | `secret: string` | `string` | ≤16 位返回 `****`；更长保留前后各 4 位 |
| `isProductionEnv()` | 无 | `boolean` | 安全读取 NODE_ENV；浏览器无 process 时返回 false |

### 类型守卫

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `isRecord(value)` | `unknown` | `value is Record<string, unknown>` | 排除数组与 Date/Map/Set/Promise |
| `isFunction(value)` | `unknown` | `value is (...args: unknown[]) => unknown` | 函数判定 |
| `toRecord(value)` | `unknown` | `Record<string, unknown>` | 失败返回 `{}` |
| `readString(value, key, fallback?)` | `unknown`, `string`, `string` | `string \| undefined` | 安全读取字符串 |
| `readNumber(value, key, fallback?)` | `unknown`, `string`, `number` | `number \| undefined` | 安全读取有限数值 |
| `readDataArray(value)` | `unknown` | `Array<Record<string, unknown>>` | 从 `data` 字段取记录数组，逐项过滤 |
| `readRecordArray(value)` | `unknown` | `Array<Record<string, unknown>>` | 仅从对象的 `data` 字段取数组 |

### 底层调用与响应

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `invokeMethod(target, method, args, options?)` | `Record<string, unknown>`, `string`, `readonly unknown[]`, `InvokeOptions?` | `unknown` | 显式绑定 `this` 调用底层方法；方法缺失抛带码错误 |
| `invokeWithRetry(target, method, args, options?)` | 同上 | `Promise<T>` | 带重试的动态调用 |
| `unwrapResponse(response, category, unwrapData?)` | `unknown`, `ErrorCategory`, `boolean` | `T` | 解包未知形态响应的 `error` 字段 |
| `unwrapData(response, category?)` | `unknown`, `ErrorCategory?` | `T` | 先判 `error` 再取 `data`；缺 `data` 抛 `INVALID_RESPONSE` |
| `toPaginatedList(result, numericKeys?)` | `unknown`, `readonly string[]` | `T` | 归一分页列表，逐项过滤非记录元素 |
| `buildInitOptions(config, storage)` | `CloudBaseConfig`, `MemoryStorage` | `Record<string, unknown>` | 把公开配置映射为官方 init 入参 |

---

## 4. 云存储（BucketStorageService）

基于官方 `app.storage.from(bucket)` 的 Bucket 对象接口，覆盖对象管理与 Bucket 管理全部能力。遵循官方 V4 契约：对象方法签名、参数与返回类型与官方文档一致，返回官方 `{ data, error }`，不重复封装错误；参数与返回类型从官方真实方法推导，避免契约漂移。

```ts
import { BucketStorageService } from 'cloudsdkone'

const storage = new BucketStorageService(app, {
    bucket: 'images',
    prefix: 'users/u1',         // 可选：配置后对象路径必须位于该前缀下
})

// 上传：body 为官方 FileBody，options 为官方 FileOptions（如 contentType/upsert）
const { data, error } = await storage.upload('users/u1/avatar.png', fileBody, { contentType: 'image/png' })

// 签名链接：expiresIn 单位秒，透传官方，不施加全局有效期上限
const signed = await storage.createSignedUrl('users/u1/avatar.png', 3600, { download: 'a.png' })
```

### 对象管理 API

配置 `prefix` 时对象方法先做归属前缀校验（`assertPathInPrefix`），越权抛 `STORAGE_PATH_FORBIDDEN`；未配置时只做基础路径校验（`assertObjectPath`）。配置 `prefix` 后 `list(path?)` 允许省略、等于前缀或位于其下。返回官方 `{ data, error }`。

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `storage.upload(path, body, options?)` | `path: string`, `body: BucketFileBody`, `options?: FileOptions` | `Promise<BucketResult<UploadResult>>` | 上传对象；options 沿用官方 `contentType`/`upsert` 等 |
| `storage.update(path, body, options?)` | 同 `upload` | `Promise<BucketResult<UploadResult>>` | 覆盖更新对象 |
| `storage.download(path, options?, params?)` | `options?: DownloadOptions`, `params?: FetchParameters` | 官方下载返回 | 下载对象 |
| `storage.list(path?, options?, params?)` | `path?: string`, `options?: 官方 list 选项`, `params?: FetchParameters` | 官方列表返回 | 列举对象 |
| `storage.info(path)` | `path: string` | `Promise<BucketResult<ObjectInfo>>` | 取对象元信息（官方字段） |
| `storage.exists(path)` | `path: string` | `Promise<BucketResult<boolean>>` | 判断对象是否存在 |
| `storage.remove(paths)` | `readonly string[]` | `Promise<BucketResult<FullObject[]>>` | 批量删除 |
| `storage.copy(from, to, options?)` | `from/to: string`, `options?: DestinationOptions` | `Promise<BucketResult<{ path: string }>>` | 复制对象 |
| `storage.move(from, to, options?)` | 同 `copy` | `Promise<BucketResult<{ message: string }>>` | 移动对象 |
| `storage.createSignedUrl(path, expiresIn, options?)` | `expiresIn: number`（秒）, `options?: SignedUrlOptions` | `Promise<BucketResult<{ fullSignedURL: string }>>` | 单对象签名链接，对齐官方签名 |
| `storage.createSignedUrls(paths, expiresIn, options?)` | `readonly string[]`, `expiresIn: number`, `options?: SignedUrlOptions` | `Promise<BucketResult<Array<{ path, fullSignedURL, error }>>>` | 批量签名链接 |
| `storage.createSignedUploadUrl(path, options?)` | `options?: { upsert?: boolean }` | 官方返回 | 生成上传签名 URL |
| `storage.uploadToSignedUrl(path, token, body, options?)` | `token: string`, 其余同上 | 官方返回 | 用签名 URL 上传 |
| `storage.getPublicUrl(path, options?)` | `options?: PublicUrlOptions` | `{ data: { publicUrl: string } }` | 取公开 URL |
| `storage.throwOnError()` | 无 | `BucketStorageService`（返回门面自身） | 启用错误抛出模式；作用于已缓存的官方客户端并支持链式调用 |
| `storage.setHeader(name, value)` | `name: string`, `value: string` | `BucketStorageService`（返回门面自身） | 设置自定义请求头；作用于已缓存的官方客户端并支持链式调用 |

### Bucket 管理 API

以下方法直接透传官方 `app.storage`，不做归属校验（管理面操作）：`listBuckets(options?)`、`getBucket(bucketId)`、`createBucket(bucketId, options?)`、`updateBucket(bucketId, options)`、`deleteBucket(bucketId)`。

### 聚合与清理工具

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `storage.listPaths(prefixPath, options?)` | 目录前缀、`{ maxObjects?, pageSize? }` | `{ paths, isTruncated }` | 游标分页遍历前缀下全部对象；默认上限 1000、页 100 |
| `storage.cleanupOrphans(options)` | `{ prefix, isReferenced, maxObjects?, pageSize?, dryRun? }` | `{ scanned, orphans, deleted, isTruncated }` | 删除 `isReferenced` 判为 false 的对象；`dryRun` 不实际删除 |

路径规范与归属校验由 `assertObjectPath`、`normalizePrefix`、`assertPathInPrefix` 导出：非空、无首尾斜杠、无空段/`.`/`..`/反斜杠/控制字符，拒绝编码后的分隔符或点段穿越；归属要求路径以「前缀/」开头，空前缀不允许，越权抛 `STORAGE_PATH_FORBIDDEN`。

### 安全边界

- 对象路径归属最终由 `storage.objects` 的 RLS 策略与调用身份决定；门面校验只提供前置防跨租户保护。
- 签名链接有效期由官方 `expiresIn`（秒）决定，本包不施加 300–900 秒硬性范围；`adapters/storage.ts` 的 `validatePresignExpiry` 也仅对显式传入的 `maxExpiry` 做可选钳制。
- 同一 Bucket 的官方客户端实例在门面内缓存；`throwOnError()` 与 `setHeader()` 返回门面自身以支持链式调用，配置对后续全部对象方法持续生效。
- 管理面操作（Bucket 增删改查）不做路径归属校验，调用方须自行保证管理权限。

---

## 5. 薄适配函数（adapters）

官方 API 与框架口径不一致的部分，调用官方 API 前后按需使用。

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `adaptSession(session)` | `unknown` | `FrameworkSession` | 官方 `access_token`/`refresh_token`/`expires_in` 补出 camelCase 别名 |
| `toOfficialSession(session)` | `unknown` | `OfficialSession` | 反向转回 snake_case（含 `expires_in`）供官方 `setSession` 使用 |
| `validateUploadPolicy(options, config?)` | `UploadPolicyOptions`, `StorageSecurityConfig?` | `void` | 上传前校验路径、大小、MIME 与扩展名白名单 |
| `validatePresignExpiry(expiry?, maxExpiry?)` | `number?`, `number?` | `number` | 归一签名有效期：缺省或非法回退 300；仅当显式提供 `maxExpiry` 时钳制到该上限，不再施加全局 900 秒限制 |
| `sanitizeFunctionOptions(options)` | `Record<string, unknown>` | `Record<string, unknown>` | 只保留官方字段（`name/data/type/method/path/header/parse/query/search`）；`options.callback` 会被过滤，callback 请作为 `callFunctionV4` 第二参数传入 |
| `validateConnectorMethod(method?)` | `string?` | `string` | 归一为小写并检查连接器方法白名单，缺省 `post`（连接器所在的 `app.apis` 属官方已废弃模块，需额外安装 `@cloudbase/apis` 并 `registerApis`） |
| `normalizeFunctionResponse(response)` | `ICallFunctionResponse` | `NormalizedFunctionResponse` | 按 V4 口径归一为 `{requestId, result, code, message}`；以响应是否含 `result` 键判成功（官方 2xx 恒带 result 键），result 为 null/undefined 的成功不被误判 |

```ts
import {
    adaptSession, toOfficialSession,
    validateUploadPolicy, validatePresignExpiry,
    sanitizeFunctionOptions, validateConnectorMethod, normalizeFunctionResponse,
} from 'cloudsdkone'

const { data: { session } } = await app.getAuth().getSession()
const adapted = adaptSession(session)
await app.getAuth().setSession(toOfficialSession({ accessToken: 'at', refreshToken: 'rt' }))

validateUploadPolicy({ cloudPath: 'images/a.png', filePath: bytes, mimeType: 'image/png' }, {
    allowedMimeTypes: ['image/png'],
    allowedExtensions: ['.png'],
    maxFileSize: 1024 * 1024,
})

await app.callFunction(sanitizeFunctionOptions({ name: 'echo', data: { a: 1 }, retry: true }))
const method = validateConnectorMethod('get') // 使用 app.apis 前需按官方文档安装 @cloudbase/apis 并 registerApis
```

校验失败统一抛 `CloudBaseSdkError`。

两组上传类型按契约分离，避免同名冲突：

- `BucketFileBody` / `FileOptions`：`BucketStorageService.upload/update` 的 body/options 参数类型（自官方 `app.storage.from(bucket).upload` 推导，含 `contentType`/`upsert` 等官方字段），从 `cloudsdkone/modules/storage` 导出；根入口的 `FileBody` / `UploadOptions` 为同一官方契约的等价命名，供通用适配场景使用。
- `UploadPolicyOptions`（内容类型 `UploadPolicyBody`）：`validateUploadPolicy` 的旧口径入参，`cloudPath`（必填）、`filePath` / `fileBody`（二选一，同时传入抛 `STORAGE_INVALID_OPTIONS`）、`mimeType`、`size`、`headers`、`onUploadProgress`。本地路径对象 `{ filePath: string }` 必须显式提供 `size`。

`StorageSecurityConfig`：`allowedMimeTypes`、`allowedExtensions`、`maxFileSize`、`maxSignedExpiry`（供消费端传给官方签名接口；不传时 `validatePresignExpiry` 不再限制 900 秒）。

---

## 6. PostgreSQL 直连（Node 专用）

```ts
import { PgSdk, sql, withPg } from 'cloudsdkone/modules/pg'

const pg = PgSdk.create({
    host: 'db.example.com', port: 5432, user: 'app',
    password: process.env.DB_PASSWORD, database: 'app', ssl: true,
})
try {
    const rows = await pg.query<{ id: string }>(sql`select id from users where id = ${userId}`)
    await pg.transaction(async (tx) => {
        await tx.execute(sql`update users set active = ${true} where id = ${userId}`)
    })
} finally {
    await pg.close()
}

await withPg(config, async (client) => client.queryValue<number>(sql`select count(*) from users`))
```

### 客户端（PgSdk）

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `PgSdk.create(config)` | `config: PgConfig` | `PgSdk` | 创建实例；同配置共享连接池（引用计数） |
| `PgSdk.shutdownAll()` | 无 | `Promise<void>` | 关闭全部连接池，用于进程退出 |
| `pg.query<T>(input, params?)` | `string \| PgStatement`, `PgQueryParams?` | `Promise<PgQueryResult<T>>` | 执行查询 |
| `pg.queryOne<T>(input, params?)` | 同上 | `Promise<T \| null>` | 取首行 |
| `pg.queryValue<V>(input, params?)` | 同上 | `Promise<V \| null>` | 取首行首列标量 |
| `pg.execute(input, params?)` | 同上 | `Promise<PgMutationResult>` | 执行写语句 |
| `pg.transaction(handler, options?)` | `handler: (tx: PgTransactionContext) => Promise<T>`, `options?: PgTransactionOptions` | `Promise<T>` | 事务；支持隔离级别、只读、延迟与重试次数 |
| `pg.healthCheck()` | 无 | `Promise<PgHealthResult>` | 健康检查，失败不抛错 |
| `pg.close()` | 无 | `Promise<void>` | 释放连接租约；幂等 |
| `pg.settings` | — | `PgSettingsSnapshot` | 脱敏配置快照 |
| `pg.poolStats` | — | `PgPoolStats` | 连接池状态 |

`PgTransactionOptions`：`isolationLevel`（`read committed`/`repeatable read`/`serializable`）、`readOnly`、`deferrable`（仅支持 `serializable + readOnly`）、`retries`（0–5）。事务重试只保证数据库写入不重复；handler 内的 HTTP 调用、发信、文件写入等外部副作用必须自行幂等，或显式传 `retries: 0`。

### SQL 构造

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `sql(strings, ...values)` | 模板标签 | `SqlFragment` | 参数化 SQL；插值生成 `$n` 占位符 |
| `identifier(name)` | `name: string` | `SqlFragment` | 转义标识符；按点号分段加双引号，仅接受白名单字符 |
| `escapeIdentifier(name)` | `name: string` | `string` | 同上，返回字符串 |
| `join(fragments, separator?)` | `readonly SqlFragment[]`, `string?` | `SqlFragment` | 拼接片段并统一编号，默认 `', '` |
| `raw(text)` | `text: string` | `SqlFragment` | 原样内嵌 SQL，**仅限代码内固定文本** |
| `toPgStatement(input, params?)` | `string \| PgStatement`, `PgQueryParams?` | `PgStatement` | 归一化语句对象 |

`query`/`execute` 的字符串形态不做自动参数化，外部输入必须经模板插值传入。

### 配置与错误

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `resolvePgConfig(config)` | `PgConfig` | `ResolvedPgConfig` | 合并默认值并校验；生产环境强制 TLS |
| `toPoolConfig(config)` | `ResolvedPgConfig` | `PoolConfig` | 映射为 pg 驱动配置 |
| `buildPoolKey(config)` | `ResolvedPgConfig` | `string` | 生成连接池指纹（不含凭证原文） |
| `toSettingsSnapshot(config)` | `ResolvedPgConfig` | `PgSettingsSnapshot` | 脱敏配置快照 |
| `PG_DEFAULT_CONFIG` | — | 常量对象 | 默认端口、池大小、超时等 |
| `PgSdkError.from(error, options?)` | `unknown`, `{ isProduction? }` | `PgSdkError` | 错误归一；生产模式不携带 `cause` |
| `isRetryablePgError(error)` | `unknown` | `boolean` | 仅串行化冲突与死锁可重试 |
| `isUniqueViolation(error)` | `unknown` | `boolean` | 唯一约束冲突判定 |
| `getPgErrorMessage(code)` | `PgErrorCode` | `string` | 取错误码通用文案 |
| `PG_ERROR_CODES` | — | 常量对象 | 26 个稳定错误码 |
| `createConfigError(message)` | `string` | `PgSdkError` | 构造配置错误 |

### 结果映射

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `firstRow(rows)` | `readonly T[]` | `T \| null` | 取首行 |
| `firstValue(result)` | `PgQueryResult` | `V \| null` | 取首行首列标量 |
| `mapRows(rows, mapper)` | `readonly PgRow[]`, `PgRowMapper<T>` | `T[]` | 显式行映射 |
| `toPgQueryResult(result, durationMs)` | pg `QueryResult`, `number` | `PgQueryResult<T>` | 转换查询结果 |
| `toPgMutationResult(result, durationMs)` | pg `QueryResult`, `number` | `PgMutationResult` | 转换写结果 |
| `toPgField(field)` | pg `FieldDef` | `PgField` | 转换列元信息 |

查询结果中 `int8`/`numeric`/`decimal` 仍以字符串返回，避免大整数精度丢失。

### PostgREST 风格构建器（PgPostgrest）

在纯 `pg` 连接之上以参数化 SQL 复刻官方 Web v4 `db.from()/db.rpc()` 调用形态（`db.from(table)` 提供 `select/insert/update/upsert/delete`，`db.rpc(fn, params, options)` 提供函数调用；支持过滤器、修饰符与关联查询，await 时返回 `{ data, error, count? }`）：

- `upsert` 未传 `onConflict` 时按 `pg_index` 主键冲突更新，无法确定主键时返回错误；`ignoreDuplicates` 可同时保留 `onConflict` 目标；多行写入缺失列使用 `DEFAULT`。
- `upsert` 不支持过滤器（带过滤器返回错误且不执行 SQL），所有写入行必须包含冲突列；避免把「按过滤更新」误当作 `ON CONFLICT` 处理。
- `update` / `delete` 必须带至少一个过滤器，否则返回错误且不执行 SQL。
- 嵌入关联外键默认从 `pg_constraint` 自动加载（可注入 `relations` 覆盖）；支持嵌入星号（`to_jsonb` 聚合）、`count`、`!inner`、`!外键/约束名` 消歧、关联列过滤（`EXISTS`）、引用表排序/`limit`/`range` 与 `order("alias(column)")`。
- `rpc` 对标量/JSON 返回自动解包，`SETOF` 表函数保持行数组并支持链式过滤/排序/分页；`options.get` 为兼容官方签名被接受（直连 SQL 始终本地执行），`count` 的 `planned`/`estimated` 模式统一按精确计数执行。
- `abortSignal` 触发后立即拒绝调用方等待；已发出的底层 SQL 由 `pg` 驱动继续执行至完成（直连无法取消服务端语句）。错误对象保留 PostgREST 的 `message/details/hint/code`。

### 持久化 Store（`pg/store`）

单表 `cloudfunctionone_kv`（默认，可选 `table`）承载命名空间键值：`namespace + id` 复合主键、`data JSONB`、`expire_at BIGINT`（毫秒）、`updated_at BIGINT`。过期记录在读取与条件更新时视为不存在，`insert` 可接管过期记录，正确性不依赖清理任务。

| 接口 | 说明 |
|---|---|
| `buildPgKvSchemaSql(table?)` | 生成建表与过期部分索引 SQL，由迁移流程执行；Store 运行时不做 DDL |
| `createPgKvStore({ executor, table?, now? })` | 返回 `PgKvStore`：`get/set/insert/update/updateWhere/replaceWhere/updateWhereLt/updateWhereGt/inc/incWhereLessThan/decIfExists/remove/removeWhere/removeExpired`；`executor` 可传 `PgSdk` 或事务上下文 |
| `createPgIdempotencyStore(kv, namespace)` | 对齐中间件 `IdempotencyStore`（幂等占位、条件写回、重放） |
| `createPgCircuitStore(kv, namespace)` | 对齐中间件 `CircuitStore`（熔断状态与半开探测 CAS） |
| `createPgQuotaStore(kv, namespace)` | 对齐中间件 `QuotaStore`（条件自增判限、条件自减回滚） |
| `createPgLockoutStore(kv, namespace)` | 对齐设备鉴权 `LockoutStore`（失败窗口与锁定） |
| `createPgAccessTokenStore(kv, namespace)` | 对齐小程序域包 `AccessTokenStore`（令牌并发锁与写回） |
| `createPgTaskLockStore(kv, namespace)` | 对齐运行时 `TaskLockStore`（任务时间片认领与 owner 条件释放） |
| `createPgWindowLimiter(kv, { namespace, windowMs, limit, now? })` | 分布式固定窗口限流：`consume(key)` 返回是否在限额内 |

约束：表名经 `escapeIdentifier` 校验；字段名必须匹配 `^[A-Za-z_][A-Za-z0-9_]*$` 并作为参数传入 JSONB 函数；记录中的 `expireAt` 由适配器同步到 `expire_at` 列；`replaceWhere` 为条件合并写入（保留原记录字段，避免写回丢失 TTL）；条件更新与条件自增均在单条 SQL 内完成。

#### 云函数内 PostgREST RPC（`app.rdb().rpc()`）

云函数运行时（个人版等无 PG TCP 直连的环境）通过官方 `app.rdb().rpc()` 调用数据库函数完成原子 KV 操作，与 `PgKvStore` 同契约，可直接交给上述适配器：

| 接口 | 说明 |
|---|---|
| `createPgRestKvStore({ rpc })` | 注入 `PgRestRpcClient`（`rpc(fn, params) => Promise<{ data, error }>`）返回 `PgKvStore` |
| `createCloudBasePgRestRpc(app)` | 用 `CloudBaseApp` 的官方 `app.raw.rdb().rpc(fn, params)` 构造 RPC 端口 |
| `createCloudBasePgRestKvStore(app)` | 组合前两者，云函数内直接取得 `PgKvStore` |

RPC 函数（`cb_kv_get`/`set`/`insert`/`update`/`update_where`/`replace_where`/`update_where_lt`/`update_where_gt`/`inc`/`inc_where_less`/`dec_if_exists`/`remove`/`remove_where`/`remove_expired`）由消费方 `cloudfunctionone` 维护的迁移 SQL 创建（见其 `scripts/pg/migrations/` 目录，本 SDK 仓库不含迁移资产）：SECURITY DEFINER、固定 `search_path`、表启用 RLS，仅授予 `service_role` 执行权限。

官方 `app.rdb().rpc()` 会把 `false`/`0`/`null` 等 falsy 标量响应归一为 `{}`，无法与真实空对象区分；包装迁移将非 void 函数统一改为返回 jsonb 包装对象：`cb_kv_get` → `{"data": ...}`、`insert` → `{"inserted": bool}`、`replace_where` → `{"replaced": bool}`、计数函数 → `{"count": int}`；`set`/`inc` 保持 void（HTTP 204）。`createPgRestKvStore` 按包装字段解包，非预期形态抛 `PG_REST_RESPONSE_INVALID`。

---

## 7. 其余模块门面（认证 / 实时推送 / AI / 关系型）

四个模块的门面均由 `new XxxService(app)` 创建，底层复用官方实例，方法签名与返回值沿用官方契约（认证为 `{ data, error }`，关系型为 PostgREST 响应）。

### 认证服务（AuthService）

`AuthService` 收口官方 GoTrue 客户端的全部认证能力，签名与返回沿用官方 `{ data, error }`。`new AuthService(app)`，底层客户端经 `auth.client` 可取。

| 分类 | 方法 |
|---|---|
| 注册与登录 | `signUp`、`signInWithPassword`、`signInWithOtp`、`verifyOtp`、`resend`、`signInAnonymously`、`signInWithOAuth`、`signInWithOpenId`、`signInWithPhoneAuth`、`signInWithSAML`、`signInWithSSO`、`signInWithCAS`、`exchangeTicketForSession`、`signInWithCustomTicket`、`signInWithIdToken`、`exchangeCodeForSession` |
| 会话 | `setSession`、`getSession`、`getUser(jwt?)`、`refreshSession`、`signOut`、`onAuthStateChange`、`getClaims(jwt?)` |
| 用户与身份源 | `updateUser`、`resetPasswordForEmail`、`reauthenticate`、`linkIdentity`、`unlinkIdentity`、`getUserIdentities` |
| 票据与多因素 | `createTicket(uid, options?)`（Node 服务端，需 `authMode: 'cloudbase'` 且客户端提供对应能力，见第 8 章）、`auth.mfa`（官方 MFA 子门面，含 enroll/challenge/verify/challengeAndVerify/list/assuranceLevel/unenroll） |

```ts
import { AuthService } from 'cloudsdkone'
const auth = new AuthService(app)
const { data, error } = await auth.signInWithPassword({ email: 'a@b.com', password: '***' })
const { data: { subscription } } = auth.onAuthStateChange((event, session) => { /* ... */ })
```

### 实时推送（RealtimeService）

`RealtimeService` 收口 `app.realtime()`，覆盖 Broadcast / Presence / Postgres CDC 三大体系。频道对象 `channel()` 返回官方 `RealtimeChannel`，其 `on` / `send` / `subscribe` / `track` / `presenceState` 等按官方文档使用。

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `realtime.channel(topic, params?)` | `topic: string`, `params?: RealtimeChannelOptions` | `RealtimeChannel` | 创建/取得频道 |
| `realtime.getChannels()` | 无 | `RealtimeChannel[]` | 全部频道 |
| `realtime.removeChannel(channel)` | `RealtimeChannel` | 官方返回 | 移除单个频道 |
| `realtime.removeAllChannels()` | 无 | 官方返回 | 移除全部频道 |
| `realtime.setAuth(token?)` | `token?: string \| null` | 官方返回 | 设置 Realtime 鉴权令牌 |

Postgres CDC 过滤器 `postgresChangesFilter` 及全部 Realtime 类型（频道、载荷、Presence、Postgres 变更）从主入口转出。

### AI 能力（AIService）

`AIService` 收口 `app.ai()`：模型实例、Bot 与错误契约均为官方原样，方法签名与返回类型对齐 Web v4 官方文档（`ai.md`）。底层实例经 `client` / `createModel` / `createImageModel` / `bot` 暴露，门面额外提供文档方法的显式封装，便于静态检查。

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `ai.client` | — | `AIInstance` | 底层官方 AI 实例（缓存同一实例） |
| `ai.createModel(model, options?)` | `model: string`（模型组名，官方示例 `cloudbase`）, `options?` | `ChatModelInstance` | 创建对话模型，模型组名；具体模型 ID 在生成入参 `model` 字段指定 |
| `ai.createImageModel(provider)` | `provider: 'hunyuan-image' \| 'cloudbase' \| string` | `ImageModelInstance<T>` | 创建图像生成模型，保留 provider 泛型 |
| `ai.registerFunctionTool(tool)` | `FunctionTool` | `void` | 注册函数工具；同一 AI 实例缓存，对后续 `createModel` 生效 |
| `ai.registerModel(name, model)` | `name: string`, `model` | `void` | 注册自定义模型（官方 AI 页未列，属底层能力透传） |
| `ai.generateText(input, options?)` | `ChatGenerateTextInput`（含 `model`/`messages`/`temperature`/`topP`/`toolChoice`/`tools`/`maxSteps`/`onStepFinish` 等）, `ReqOptions?` | `Promise<ChatGenerateTextResult>` | 对话生成，默认 `cloudbase` 模型组；结果体含 `text`/`messages`/`usage`/`rawResponses` 与可选 `error` |
| `ai.streamText(input, options?)` | 同上, `ReqOptions?` | `Promise<ChatStreamTextResult>` | 流式生成，`textStream`/`dataStream` 为官方异步流 |
| `ai.generateImage(input)` | `HunyuanARGenerateImageInput` | `Promise<HunyuanARGenerateImageOutput>` | 图像生成，默认 `hunyuan-image`；仅服务端可用 |
| `ai.bot` | — | `BotInstance` | 官方 Bot 实例（文档外能力可直接用） |

官方 `Bot` 类全部 20 个方法均有 `ai.botXxx(props, options?)` 显式封装（`options?: ReqOptions` 透传 timeout）。文档列出的 10 个方法返回官方流或按文档字段收窄的响应类型：

| 接口 | 返回值 |
|---|---|
| `ai.botGet(props)` | `Promise<BotInfo>` |
| `ai.botList(props)` | `Promise<BotListResult>`（`total` / `botList`） |
| `ai.botSendMessage(props)` | `Promise<BotStreamResult>`（`textStream` / `dataStream` / `eventSourceStream`） |
| `ai.botGetChatRecords(props)` | `Promise<ChatRecordsResult>`（`total` / `recordList`） |
| `ai.botSendFeedback(props)` | `Promise<void>` |
| `ai.botGetFeedback(props)` | `Promise<FeedbackResult>`（`feedbackList` / `total`） |
| `ai.botUploadFiles(props)` | `Promise<void>` |
| `ai.botGetRecommendQuestions(props)` | `Promise<BotStreamResult>` |
| `ai.botCreateConversation(props)` | `Promise<Conversation>` |
| `ai.botGetConversation(props)` | `Promise<ConversationListResult>`（`total` / `conversations`） |

另 10 个为官方 SDK 提供但 `ai.md` 未列出的方法，返回官方契约（`Promise<Object>` 或流），入参类型从官方 Bot 方法推导并以 `Bot*Input` 导出：

| 接口 | 返回值 |
|---|---|
| `ai.botCreate(props)` | `Promise<Object>` |
| `ai.botUpdate(props)` | `Promise<Object>` |
| `ai.botDelete(props)` | `Promise<Object>` |
| `ai.botDeleteConversation(props)` | `Promise<Object>` |
| `ai.botSpeechToText(props)` | `Promise<Object>` |
| `ai.botTextToSpeech(props)` | `Promise<Object>` |
| `ai.botGetTextToSpeechResult(props)` | `Promise<Object>` |
| `ai.botGenerateBot(props)` | `Promise<BotStreamResult>` |
| `ai.botGetPreview(props)` | `Promise<BotStreamResult>` |
| `ai.botGenerateImage(props)` | `Promise<Object>`（Bot 内置生图，区别于图像模型 `generateImage`） |

```ts
import { AIService } from 'cloudsdkone'
const ai = new AIService(app)
const result = await ai.generateText({ model: 'hy3', messages: [{ role: 'user', content: '你好' }] })
// 生成类错误在结果体 error 字段返回，不抛异常，须主动判别
if (result.error) {
    console.error('生成失败:', result.error)
} else {
    console.log(result.text)
}
const botInfo = await ai.botGet({ botId: 'botId-xxx' })
const stream = await ai.botSendMessage({ botId: 'botId-xxx', msg: '你好', history: [] })
for await (const text of stream.textStream) console.log(text)
```

**对齐结果（对齐 Web v4 `ai.md`）**

- 方法签名：`createModel` 保留官方 `options`（`defaultModelSubUrl`），`createImageModel` 的 provider 泛型从官方 `'hunyuan-image' | 'cloudbase' | (string & {})` 推导，补齐此前缺失的 `'cloudbase'`。
- 入参与返回：生成/流式入参从官方 `ReactModel.generateText/streamText` 推导（含文档列出的 `topP`/`toolChoice`/`maxSteps`/`onStepFinish`，以及官方额外的 `temperature`/`top_p`/`abortSignal`）；Bot 流式结果从官方 `sendMessage` 推导；文档声明但 SDK 未导出的 `BotInfo`/`BotListResult`/`ChatRecordsResult`/`FeedbackResult`/`Conversation`/`ConversationListResult` 按文档字段定义。
- 错误处理：保持官方契约——生成结果体带可选 `error`，Bot 方法以 Promise 拒绝表达失败，门面不归一为 `CloudBaseSdkError`。
- 类型导出：`ImageProvider` 与全部入参/返回契约从主入口转出；Bot 20 个方法全部封装——文档 10 个（语义化返回）+ 文档外 10 个（官方 `Promise<Object>`/流，入参以 `Bot*Input` 转出）。

**处理约定（已定，无需再确认）**

1. **模型组**：便捷方法 `generateText`/`streamText` 固定 `cloudbase`、`generateImage` 固定 `hunyuan-image`，与官方文档基础示例一致。不给便捷方法增加 `provider` 参数（会使返回类型退化为联合类型，破坏静态检查）；自定义模型组经 `createModel`/`createImageModel` 取官方实例调用。`generateImage` 固定 provider 意味着 `cloudbase` provider 的多模态生图（`CloudbaseGenerateImageInput`）不走便捷方法，需用 `ai.createImageModel('cloudbase').generateImage(...)`。
2. **底层能力**：`createModel` 的 `options`（`defaultModelSubUrl`）与 `registerModel` 是官方 SDK 底层能力，官方 AI 文档页未列出。本包按底层签名透传（对齐文档不等于删减 SDK 能力），但将其标注为**非文档公开契约**：行为以 SDK 版本为准，本包不做跨版本兼容承诺，业务代码慎用。
3. **错误与环境**：生成类 `error` 在结果体返回、Bot 方法以 Promise 拒绝表达失败，门面不归一、不做二次判别。调用方须主动判别 `result.error`（见上方示例，否则失败时 `result.text` 为空且无感知）；`streamText` 结果体同样带 `error`，流式消费前亦须判别。图像生成仅服务端可用，门面**不做运行时环境检测**（polyfill 环境可能误判），由消费端保证运行环境。

注：此前 README 描述为「模型与 Bot 均为官方对象、方法按文档使用」，本轮已将文档方法显式封装到门面；随后进一步补齐官方 Bot 类全部 20 个方法（含文档外 10 个），同时保留 `ai.bot` 官方实例入口。

### 关系型门面（RdbService）

`RdbService` 收口 `app.rdb()` 的 PostgREST 表级 CRUD 与数据库函数调用。`from(table)` 返回官方查询构建器，`select` / `insert` / `upsert` / `update` / `delete` 及过滤/修饰符（`eq/neq/gt/gte/lt/lte/in/like/is/order/limit/range/single/maybeSingle`）均沿用官方 API。`rpc(functionName, params?, options?)` 返回官方可等待查询对象（支持 `.eq/.order/.limit/.single/.maybeSingle` 等常用链式方法）；本地 SDK 类型未声明 `rdb().rpc()`，门面经运行时守卫后返回官方对象，完整能力可通过 `rdb.client` 访问。与第 6 章的 `pg` 直连并存：门面走 SDK，直连走 Node 驱动。

```ts
import { RdbService } from 'cloudsdkone'
const rdb = new RdbService(app)
const { data, error } = await rdb.from('notes').select('*').eq('status', 'active').order('createdAt')
const result = await rdb.rpc('search_notes', { keyword: '云开发' }).eq('status', 'active').limit(10)
```

### 仍直调官方的能力

云托管等非六模块能力经底层 `app.raw` 调用（本包不封装 `cloudrun` 门面；函数型云托管仍可经 `callFunctionV4({ type: 'cloudrun', ... })` 调用）：

```ts
// 云托管：需在云开发平台为角色配置 CloudrunHttpApiAllow 策略
const result = await app.raw.callContainer({
    name: 'web',
    method: 'POST',
    path: '/deploy',
    data: {},
})
```

数据模型模块（`app.models`，对应 `@cloudbase/model`）与文档型实时监听（`collection.watch()`，对应 `@cloudbase/realtime`）已在官方 v4 标记废弃且默认不挂载，本包不提供封装，也不在示例中使用。

官方类型从主入口转出：

```ts
import type {
    Result, SafeResult, ICloudbaseError, CloudbaseErrorLike,
    ICloudbaseConfig, ICloudbase, CloudbaseClient,
    AuthCapability, DatabaseCapability, FunctionsCapability,
    StorageCapability, RealtimeCapability,
    AuthClientInstance, AIInstance, ChatModelInstance, ImageModelInstance, BotInstance,
    RealtimeChannel, RdbClient, RdbTableName, RdbRpcOptions, RdbRpcResponse, RdbRpcQuery,
    DatabaseConfig,
} from 'cloudsdkone'
```

---

## 8. CloudBase 规范对照

本章记录本包与 CloudBase 官方文档的对齐边界。云端配置应先于本包能力调用完成。

### 数据库权限与安全规则

文档数据库集合创建后必须配置权限，否则读写行为不符合预期。权限模型的平台兼容性如下：

| 权限 | 含义 | Web SDK 写入 |
|---|---|---|
| READONLY | 所有人可读，仅创建者/管理员可写 | 不可写，适合商品、配置等管理端数据 |
| PRIVATE | 仅创建者/管理员可读写 | 可写，适合用户私有数据 |
| ADMINWRITE | 所有人可读，仅管理员可写 | 不可写，**不要用 Web SDK 写入** |
| ADMINONLY | 仅管理员可读写 | 不可写，适合系统日志 |
| CUSTOM | 自定义安全规则 | 按规则判定，适合订单、购物车等归属校验 |

流程固定为「创建集合 → 配置安全规则 → 写代码 → 验证」，规则更新后需等待 2–5 分钟缓存生效。跨集合事务与需要管理员权限的操作应放在云函数内执行；Web 端直接写集合时使用 CUSTOM 规则（如 `auth.uid` 归属校验）。`DatabaseService` 只做参数校验与操作归一，不替代云端权限配置。

### 身份认证的平台边界

- **Web**：必须使用 `@cloudbase/js-sdk` v4 内置认证；本包 `AuthService` 收口官方 GoTrue 全部方法（登录/会话/用户/身份源/密码/MFA），返回值沿用官方 `{ data, error }`；`adaptSession` / `toOfficialSession` 仅做会话字段口径适配。禁止用云函数自实现登录。
- **云函数**：Node 端使用 js-sdk v4 的内置 Node 适配器（由本包 `CloudBaseApp` 在 Node 入口初始化），以官方调用者身份 `uid` / `customUserId` 作为授权依据；`openId` / `appId` 仅作微信侧标识，不单独用于授权。v4 已移除 v3 的 `getUserInfo` / `getEndUserInfo` / `queryUserInfo` / `getClientIP` 等 Node 端查询方法，本包不提供。
- **小程序**：天然免登录，云函数内从调用上下文读取 `WX_OPENID` 等；本包 `getWechatMiniContext` 只读取身份三元组，不读取密钥类变量。
- **自定义登录**：私钥只放服务端配置 `CloudBaseConfig.credentials`，映射为官方 `private_key` / `private_key_id` / `env_id`；签发 ticket 后才交给可信客户端换票。`createTicket` 为 Node 端能力，官方 `@cloudbase/js-sdk` 已将 `jsonwebtoken` 声明为可选依赖；该方法挂在遗留 `cloudbase.auth.App` 上，默认 `supabase`/GoTrue 客户端不提供，因此 `AuthService.createTicket` 需以 `authMode: 'cloudbase'` 初始化才可用，否则抛 `AUTH_METHOD_NOT_SUPPORTED`，不会静默失败。

### 云函数调用规范

- 事件函数保持 `exports.main(event, context)` 形态；HTTP 函数监听 9000 端口并附 `scf_bootstrap`。两者不可混用，函数类型创建后不可修改。
- 从 Web 或云函数调用事件函数使用官方 `callFunction`；调用前用本包 `sanitizeFunctionOptions` 过滤选项，避免本地字段进入底层。
- `callFunctionV4` 返回 `Result<ICallFunctionResponse<T>>`：先判 `error === null`，再读 `data.result`；响应仅保留官方 `requestId/result/code/message` 四字段，不再附加 `hasResult` 等内部标记；失败分支用 `CloudBaseSdkError.is()` 收窄可取到 `requestId`。`callback` 按本地 `@cloudbase/js-sdk` 签名作为第二参数传入，`options.callback` 会被白名单过滤。
- `sendTemplateNotification(params, opts?)` 返回官方 `{ result, requestId }` 形态。
- HTTP 访问是事件函数的网关配置（另由网关管理工具配置），不是 HTTP 函数本身；匿名访问前须确认访问路径已创建且函数安全规则允许。
- 云函数通过环境变量注入配置，禁止硬编码密钥。本包不封装部署流程，函数创建与部署按 CloudBase MCP 或 CLI 规范执行。

---

## 9. 错误处理约定

- 校验与门面能力失败统一抛 `CloudBaseSdkError`（主入口）或 `PgSdkError`（PG 入口），含 `code`、`category`、`message`；两类例外按其契约判别：云函数 `callFunctionV4` 以 `Result` 的 `error` 分支返回，PostgREST 风格查询（`PgPostgrest`）与官方模块门面以 `{ data, error }` 返回。
- 官方 API 返回 `Result<T,E>` 时按官方契约判别 `error`，不要与本包错误形状混用；`callFunctionV4` 的失败分支实例为 `CloudBaseSdkError`，可用 `CloudBaseSdkError.is()` 收窄。
- 生产模式下 `CloudBaseSdkError` / `PgSdkError` 在构造时即把 `.message` 泛化为通用文案，原始错误仅保留在 `cause` 供内部日志；`toJSON()` 泛化 `message` 并剔除堆栈与内部明细，对外一律使用 `toJSON()` 或 `getSafeErrorMessage()`，不要直接序列化 `.message`。
- `withRetry` 只对 network/system 类错误重试；写操作默认不重试，避免重复副作用。

---

## 10. 本地验证

仓库自带类型检查与单元测试，统一使用 pnpm 执行：

```bash
pnpm install
pnpm run typecheck
pnpm test
```

`pnpm test` 使用 vitest 的 verbose 输出，逐项列出每个用例的通过或失败。测试覆盖本包纯函数与各服务门面的桩测，不连接 CloudBase 或 PostgreSQL 真实环境；官方 SDK 与数据库执行器在测试中通过 mock / 桩实现隔离。

---

## 11. 架构决策：六模块完整门面

### 背景

本包是 `cloudfunctionone` 通过 pnpm workspace 引用的内部 SDK，服务于云函数运行时。按 CloudBase Web v4 官方文档对六个模块（认证、文档数据库、实时推送、关系型、云存储、AI）提供门面，统一实例入口、参数校验与类型转出；消费端优先依赖本包，不散落直调官方 API。云托管等按需能力经 `app.raw` 调用，不纳入六模块门面；uni-app / React Native 适配器不在本包范围。

### 决策

- 六模块门面（AuthService / DatabaseService / RealtimeService / RdbService / BucketStorageService / AIService）统一收口官方实例，方法签名与返回值沿用官方契约，不重复实现官方逻辑；文档数据库门面不封装官方已废弃的 `collection.watch()`。
- 云存储采用官方 V4 Bucket API（`app.storage.from`），对象方法签名与官方文档一致，归属前缀通过构造配置 `prefix` 可选启用；不保留基于已废弃 `uploadFile`/`getTempFileURL`/`deleteFile` 的传统存储与图片处理。
- 会话与选项适配（`adaptSession`/`toOfficialSession` 等）仍由 `adapters` 的纯函数提供，供口径转换使用。
- Node 专用 PostgreSQL 直连单独放在 `./modules/pg` 入口，与关系型 SDK 门面（`RdbService`）并存：前者走 `pg` 驱动，后者走官方 PostgREST，避免云函数产物拉入 `pg` 驱动。
- 锁定 `@cloudbase/js-sdk@4.1.0-beta.4`：这是唯一同时具备 rdb/realtime/ai/storage.from 全部 v4 能力的版本；稳定版 4.0.0 缺少这些能力，故暂用 v4 系列最新的预发布版。不引入已停止维护的 `@cloudbase/node-sdk`。

### 约束

- 所有密钥经配置注入，只存内存，不落盘；配置快照一律脱敏。
- 写入类操作默认不重试，避免重复副作用；重试仅用于网络与系统类瞬时错误。
- 数据库与存储的最终权限由云端安全规则决定，本包校验只提供前置反馈。
- 治理 Store 的条件更新必须在单条原子操作内完成，禁止先读后写。
- 直连版 `PgPostgrest` 以参数化 SQL 复刻官方 `db.from()/db.rpc()` 调用形态，不经过官方 PostgREST HTTP 与 RLS 裁决，权限由数据库连接角色决定；`options.get` 与 `count` 的 `planned`/`estimated` 模式不改变直连执行的语义。
