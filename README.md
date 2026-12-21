# CloudBase SDK

CloudBase 云函数内部公共 SDK，由 `cloudfunctionone` 工程通过 pnpm workspace 以包名 `cloudsdkone` 引用，不作为独立对外产品发布。本包基于 `@cloudbase/js-sdk@4.1.0-beta.4` 做完整门面封装（该版本对齐 Web v4 文档，具备 rdb/realtime/ai/storage.from 等全部能力；Beta 属 v4 系列预发布版，稳定版 4.0.0 缺少这些能力，故暂用最新版）：六大模块（认证、文档数据库、实时推送、关系型数据库、云存储、AI）均提供门面，底层复用官方 API 与官方 `{ data, error }` 契约；另提供实例管理、安全校验、通用工具、V4 云函数响应归一与 Node 专用 PostgreSQL 直连。

六模块门面均不重复实现官方能力，只做实例收口、参数校验与类型转出；生成/订阅/ CRUD 等语义完全沿用官方文档。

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
| `CloudBaseApp.getInstance(config)` | `config: CloudBaseConfig` | `CloudBaseApp` | 按配置指纹获取或创建实例（LRU 上限 10）。`env` 必填；`config.env` 为空时抛 `Error` |
| `CloudBaseApp.getMostRecentInstance()` | 无 | `CloudBaseApp \| null` | 取最近访问/创建的实例 |
| `CloudBaseApp.clearAll()` | 无 | `Promise<void>` | 销毁全部实例并清空内存凭证 |
| `app.getAuth()` | 无 | `SdkAuth` | 同步调用官方 `app.auth()` 取 Auth 实例（v4 GoTrue App） |
| `app.getDatabase()` | 无 | `SdkDatabase` | 取底层 database 实例，供扩展能力使用 |
| `app.getStorage()` | 无 | `SdkApp['storage']` | 取底层 storage 实例 |
| `app.getRawAppSync()` | 无 | `SdkApp \| null` | 同步取底层 app，未初始化返回 `null` |
| `app.callFunctionV4(options, callback?)` | `options: Record<string, unknown>`, `callback?: (err, res) => void` | `Promise<Result<ICallFunctionResponse<T>>>` | 调用云函数并返回判别联合：成功为 `{ data: ICallFunctionResponse<T>, error: null }`（含 `hasResult` 标记），失败为 `{ data: null, error: CloudBaseSdkError }`（携带 `code`/`message`/`requestId`）。官方按网关 statusCode 判定成败（2xx 成功，即使 result 为 null/undefined）；官方抛错（含 `throw` 模式）也收口为失败分支。`callback` 按官方签名原样透传，不参与 Result 包装 |
| `app.sendTemplateNotification(params, opts?)` | `ITemplateNotifyReq`, `{ timeout?: number }?` | `Promise<ICallFunctionResponse>` | 发送模板消息通知（Node 端），透传官方结果 |
| `app.parseContext(context)` | `context: Record<string, unknown>` | `ParseContextResult` | 解析云函数上下文（V4 字段：`memory_limit_in_mb`/`time_limit_in_ms`/`request_id`/`environ`/`function_version`/`function_name`/`namespace`）；`environment` 为对象时先序列化再交官方，官方抛错/返回非法值/未初始化均返回 `{}` |
| `app.getConfig()` | 无 | `Omit<CloudBaseConfig, 'secretId' \| 'secretKey' \| 'sessionToken' \| 'credentials' \| 'accessKey' \| 'context'>` | 取脱敏配置快照；`auth` 为浅拷贝，修改不影响内部状态 |
| `app.destroy()` | 无 | `Promise<void>` | 登出并移出缓存；登出失败不影响销毁 |
| `app.raw` | — | `SdkApp` | 底层 app 实例，未初始化时抛错 |

### `CloudBaseConfig`

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `env` | `string` | 必填 | 环境 ID |
| `accessKey` | `string` | — | Publishable Key，浏览器免密访问 |
| `secretId` / `secretKey` | `string` | — | 服务端密钥 |
| `sessionToken` | `string` | — | STS 临时凭证令牌 |
| `region` | `string` | 官方默认 | 地域 |
| `endPointMode` | `'GATEWAY' \| 'CLOUD_API'` | `'GATEWAY'` | 接入模式 |
| `authMode` | `'supabase' \| 'cloudbase'` | `'supabase'` | 认证模式；`cloudbase` 下官方默认对业务错误抛错 |
| `throw` | `boolean` | 随 `authMode` | 业务错误是否抛错；显式设置优先于 `authMode` 推导，`false` 时返回 `{code,message,requestId}` |
| `timeout` | `number` | 官方默认 | 请求超时（毫秒） |
| `lang` | `'zh-CN' \| 'en-US'` | — | 错误信息语言 |
| `auth.detectSessionInUrl` | `boolean` | `true` | 从 URL 探测会话（对齐官方 v4 默认） |
| `auth.persistence` | `'local' \| 'session' \| 'none'` | `'none'` | 会话持久化 |
| `auth.autoRefreshToken` | `boolean` | 官方默认 | 是否自动刷新令牌 |
| `auth.flowType` | `'implicit' \| 'pkce'` | 官方默认 | OAuth 流程类型 |
| `auth.emitEvent` | `boolean` | 官方默认 | 会话变化是否触发事件 |
| `credentials` | `{ privateKey, privateKeyId, envId }` | — | 自定义登录私钥，映射为官方 snake_case |
| `context` | `Record<string, unknown>` | — | 云函数免签上下文；**不入配置快照** |

凭证仅存内存、按环境 ID 隔离，不写 localStorage。相同配置复用实例，指纹覆盖全部配置字段。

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

### 服务门面

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `new DatabaseService(app)` | `app: CloudBaseApp` | `DatabaseService` | 创建门面 |
| `db.collection(name)` | `name: string` | `CollectionHandle` | 取集合引用；校验集合名 |
| `db.createCollection(name)` | `name: string` | `Promise<void>` | 创建集合；不支持时抛 `DB_CREATE_COLLECTION_UNAVAILABLE` |
| `db.command()` | 无 | `Chain` | 取官方 command 操作符工厂 |
| `db.compare(op, value)` | `op: QueryOperator`, `value: unknown` | `unknown` | 生成查询操作符（`eq/neq/lt/lte/gt/gte/in/nin/and/or/not/nor/exists/mod/all/elemMatch/size`） |
| `db.fieldUpdate(op, value?)` | `op: UpdateOperator`, `value?: unknown` | `unknown` | 生成更新操作符（`set/inc/mul/remove/push/pull/pop/unshift/shift/pullAll/addToSet`） |
| `db.regexp(pattern, options?)` | `pattern: string`, `options?: string` | `unknown` | 生成正则操作符；pattern 限 1–512 字符 |
| `db.serverDate(offset?)` | `offset?: number` | `unknown` | 生成服务端时间操作符 |
| `db.geoNear(options)` | `options: GeoNearOptions` | `unknown` | 生成地理位置近邻查询 |
| `db.geoWithin(options)` | `options: GeoWithinOptions` | `unknown` | 生成地理位置范围查询 |
| `db.geoIntersects(options)` | `options: GeoIntersectsOptions` | `unknown` | 生成地理位置相交查询 |
| `db.runTransaction(handler, options?)` | `handler: (tx: TransactionScope) => Promise<T>`, `options?: { times?: number }` | `Promise<T>` | 事务执行；默认重试 3 次；`times` 必须为非负整数 |
| `db.raw` | — | `Chain` | 底层 database 实例（惰性缓存） |

### 集合句柄（CollectionHandle）

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `col.doc(id)` | `id: DocumentId`（`string \| number`） | `DocumentHandle` | 取文档引用；校验 ID，对齐官方数字 ID |
| `col.add(data)` | `data: Record<string, unknown> \| Array<Record<string, unknown>>` | `Promise<AddResult>` (`{ id? / ids? / insertedIds?, requestId? }`) | 对齐官方单次批量 `add`；允许携带 `_id`，禁止 `_openid` |
| `col.addAll(docs)` | `docs: Array<Record<string, unknown>>` | `Promise<AddResult>` (`{ ids: string[] }`) | 兼容批量入口，每批 20 条调用官方批量 `add`；**非原子**，部分失败抛 `DB_ADD_ALL_PARTIAL` 并给出已成功条数 |
| `col.where(condition?)` | `condition?: QueryCondition` | `QueryBuilder` | 创建查询，默认空条件 |
| `col.get()` | 无 | `Promise<GetResult>` (`{ data: T[], total?, requestId? }`) | 查询集合（默认 limit 100，对齐官方） |
| `col.count()` | 无 | `Promise<CountResult>` (`{ total: number }`) | 统计文档数 |
| `col.aggregate()` | 无 | `AggregatePipeline` | 创建聚合管道 |
| `col.raw` | — | `Chain` | 底层集合对象 |

### 查询构建器（QueryBuilder）

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `q.where(condition)` | `condition: QueryCondition` | `QueryBuilder` | 追加过滤条件；递归校验危险操作符与键数预算 |
| `q.orderBy(field, direction?)` | `field: string`, `direction?: 'asc' \| 'desc'` | `QueryBuilder` | 排序字段，最长 64 字符 |
| `q.limit(value)` | `value: number` | `QueryBuilder` | 限制条数（默认 100，对齐官方），钳制到 0–1000 并取整 |
| `q.skip(value)` | `value: number` | `QueryBuilder` | 跳过条数，钳制到 0–10000 并取整 |
| `q.field(fields)` | `fields: Record<string, boolean \| 0 \| 1>` | `QueryBuilder` | 字段投影 |
| `q.get()` | 无 | `Promise<GetResult>` | 执行查询（可重试） |
| `q.count()` | 无 | `Promise<CountResult>` | 统计匹配数（可重试） |
| `q.update(data)` | `data: Record<string, unknown>` | `Promise<UpdateResult>` (`{ updated: number }`) | 条件更新；**不重试** |
| `q.remove()` | 无 | `Promise<RemoveResult>` (`{ deleted: number }`) | 条件删除；**不重试** |
| `q.watch(options)` | `options: RealtimeWatchOptions<T>` | `RealtimeListener` | 实时监听，`close()` 幂等 |
| `q.aggregate()` | 无 | `AggregatePipeline` | 创建聚合管道 |

### 文档句柄（DocumentHandle）

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `doc.field(projection)` | `projection: Record<string, boolean \| 0 \| 1>` | `DocumentHandle` | 指定返回字段 |
| `doc.get()` | 无 | `Promise<GetResult>` | 读取文档，不存在返回空数组 |
| `doc.set(data)` | `data: Record<string, unknown>` | `Promise<SetResult>` (`{ updated?, created? }`) | 覆盖写入（不存在则创建） |
| `doc.update(data)` | `data: Record<string, unknown>` | `Promise<UpdateResult>` | 局部更新 |
| `doc.remove()` | 无 | `Promise<RemoveResult>` | 删除文档 |
| `doc.watch(options)` | `options: RealtimeWatchOptions<T>` | `RealtimeListener` | 实时监听单文档 |

写入载荷统一禁止 `_openid`，更新/覆盖禁止 `_id`（`add` 除外）。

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

从 SDK 主入口（`cloudsdkone`）直接导入：`validateCollectionName(name)`、`validateDocId(id)`、`validateFilter(filter)`、`validateAggregateStructure(value)`、`validateWriteData(data, { allowId? })`、`validateProjection(projection)`、`validateOrderBy(field)`、`sanitizeLimit(limit)`、`sanitizeSkip(skip)`。全部为纯函数，校验失败抛 `CloudBaseSdkError`。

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

基于官方 `app.storage.from(bucket)` 的 Bucket 对象接口，覆盖对象管理与 Bucket 管理全部能力。遵循官方 V4 契约：所有对象方法返回官方 `{ data, error }`，不重复封装错误；参数与返回类型从官方真实方法推导，避免契约漂移。

```ts
import { BucketStorageService } from 'cloudsdkone'

const storage = new BucketStorageService(app, {
    bucket: 'images',
    minSignedUrlSeconds: 300,   // 可选，默认 300
    maxSignedUrlSeconds: 900,   // 可选，默认 900
})
const scope = { prefix: 'users/u1' }

// 上传：body 为官方 FileBody，options 为官方 FileOptions（如 contentType/upsert）
const { data, error } = await storage.upload('users/u1/avatar.png', fileBody, scope, { contentType: 'image/png' })

// 签名链接：路径须位于 scope.prefix 下，有效期钳制到配置范围
const signed = await storage.createSignedUrl('users/u1/avatar.png', { prefix: 'users/u1', expiresIn: 600 })
```

### 对象管理 API

对象方法均先做归属前缀校验（`assertPathInPrefix`），越权抛 `STORAGE_PATH_FORBIDDEN`；`scope` 传 `{ prefix }`，三方路径必须位于该前缀内。返回官方 `{ data, error }`。

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `storage.upload(path, body, scope, options?)` | `path: string`, `body: BucketFileBody`, `scope: StoragePathScope`, `options?: FileOptions` | `Promise<BucketResult<UploadResult>>` | 上传对象；options 沿用官方 `contentType`/`upsert` 等 |
| `storage.update(path, body, scope, options?)` | 同 `upload` | `Promise<BucketResult<UploadResult>>` | 覆盖更新对象 |
| `storage.download(path, scope, options?, params?)` | `options?: DownloadOptions`, `params?: FetchParameters` | 官方下载返回 | 下载对象 |
| `storage.list(path, scope, options?, params?)` | `path?: string`, `scope?`, `options?: 官方 list 选项` | 官方列表返回 | 列举对象 |
| `storage.info(path, scope)` | `path: string`, `scope` | `Promise<BucketResult<ObjectInfo>>` | 取对象元信息（官方字段） |
| `storage.exists(path, scope)` | `path: string`, `scope` | `Promise<BucketResult<boolean>>` | 判断对象是否存在 |
| `storage.remove(paths, scope)` | `readonly string[]`, `scope` | `Promise<BucketResult<FullObject[]>>` | 批量删除 |
| `storage.copy(from, to, scope, options?)` | `from/to: string`, `options?: DestinationOptions` | `Promise<BucketResult<{ path: string }>>` | 复制对象 |
| `storage.move(from, to, scope, options?)` | 同 `copy` | `Promise<BucketResult<{ message: string }>>` | 移动对象 |
| `storage.createSignedUrl(path, options)` | `options: BucketSignedUrlOptions`（含 `prefix`/`expiresIn?`/`download?`） | `Promise<BucketResult<{ fullSignedURL: string }>>` | 单对象签名链接；有效期缺省取下限，越界抛 `RangeError` |
| `storage.createSignedUrls(paths, options)` | `readonly string[]`, `BucketBatchSignedUrlOptions` | `Promise<BucketResult<Array<{ path, fullSignedURL, error }>>>` | 批量签名链接 |
| `storage.createSignedUploadUrl(path, scope, options?)` | `options?: { upsert?: boolean }` | 官方返回 | 生成上传签名 URL |
| `storage.uploadToSignedUrl(path, token, body, scope, options?)` | `token: string`, 其余同上 | 官方返回 | 用签名 URL 上传 |
| `storage.getPublicUrl(path, scope, options?)` | `options?: PublicUrlOptions` | `{ data: { publicUrl: string } }` | 取公开 URL |
| `storage.throwOnError()` | 无 | `BucketFileApi` | 切换官方 throw 模式，返回底层 Bucket 客户端 |
| `storage.setHeader(name, value)` | `name: string`, `value: string` | `BucketFileApi` | 设置官方请求头 |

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
- 签名 URL 有效期钳制到构造配置的 `[minSignedUrlSeconds, maxSignedUrlSeconds]`（默认 300–900 秒）。
- 管理面操作（Bucket 增删改查）不做路径归属校验，调用方须自行保证管理权限。

---

## 5. 薄适配函数（adapters）

官方 API 与框架口径不一致的部分，调用官方 API 前后按需使用。

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `adaptSession(session)` | `unknown` | `FrameworkSession` | 官方 `access_token`/`refresh_token`/`expires_in` 补出 camelCase 别名 |
| `toOfficialSession(session)` | `unknown` | `OfficialSession` | 反向转回 snake_case（含 `expires_in`）供官方 `setSession` 使用 |
| `validateUploadPolicy(options, config?)` | `UploadOptions`, `StorageSecurityConfig?` | `void` | 上传前校验路径、大小、MIME 与扩展名白名单 |
| `validatePresignExpiry(expiry?, maxExpiry?)` | `number?`, `number?` | `number` | 钳制签名有效期到 1–900 秒，缺省 300 |
| `sanitizeFunctionOptions(options)` | `Record<string, unknown>` | `Record<string, unknown>` | 只保留官方字段（`name/data/type/method/path/header/parse/query/search`） |
| `validateConnectorMethod(method?)` | `string?` | `string` | 归一为小写并检查连接器方法白名单，缺省 `post` |
| `normalizeFunctionResponse(response)` | `ICallFunctionResponse` | `NormalizedFunctionResponse` | 按 V4 口径归一为 `{requestId, result, code, message}`；以 `hasResult`（官方 2xx 恒带 result 键）判成功，result 为 null/undefined 的成功不被误判 |

```ts
import {
    adaptSession, toOfficialSession,
    validateUploadPolicy, validatePresignExpiry,
    sanitizeFunctionOptions, validateConnectorMethod, normalizeFunctionResponse,
} from 'cloudsdkone'

const user = (await app.getAuth().getUser()).data.user
const session = adaptSession(user)
await app.getAuth().setSession(toOfficialSession({ accessToken: 'at', refreshToken: 'rt' }))

validateUploadPolicy({ cloudPath: 'images/a.png', filePath: bytes, mimeType: 'image/png' }, {
    allowedMimeTypes: ['image/png'],
    allowedExtensions: ['.png'],
    maxFileSize: 1024 * 1024,
})
await app.uploadFile({ cloudPath: 'images/a.png', filePath: bytes })

await app.callFunction(sanitizeFunctionOptions({ name: 'echo', data: { a: 1 }, retry: true }))
const method = validateConnectorMethod('get')
await app.apis['myConnector'][method]({ params: { id: 1 } })
```

校验失败统一抛 `CloudBaseSdkError`。

`UploadOptions`：`cloudPath`（必填）、`filePath` / `fileBody`（二选一，同时传入抛 `STORAGE_INVALID_OPTIONS`）、`mimeType`、`size`、`headers`、`onUploadProgress`。本地路径对象 `{ filePath: string }` 必须显式提供 `size`。

`StorageSecurityConfig`：`allowedMimeTypes`、`allowedExtensions`、`maxFileSize`、`maxSignedExpiry`（供消费端传给官方签名接口，本包 `validatePresignExpiry` 的上限固定为 900 秒）。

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

RPC 函数（`cb_kv_get`/`set`/`insert`/`update`/`update_where`/`replace_where`/`update_where_lt`/`update_where_gt`/`inc`/`inc_where_less`/`dec_if_exists`/`remove`/`remove_where`/`remove_expired`）由迁移 SQL 创建（`scripts/pg/migrations/20261217130000_cloudfunctionone_kv_rpc.sql` 与 `20261217140000_cloudfunctionone_kv_rpc_wrap.sql`）：SECURITY DEFINER、固定 `search_path`、表启用 RLS，仅授予 `service_role` 执行权限。

官方 `app.rdb().rpc()` 会把 `false`/`0`/`null` 等 falsy 标量响应归一为 `{}`，无法与真实空对象区分；包装迁移将非 void 函数统一改为返回 jsonb 包装对象：`cb_kv_get` → `{"data": ...}`、`insert` → `{"inserted": bool}`、`replace_where` → `{"replaced": bool}`、计数函数 → `{"count": int}`；`set`/`inc` 保持 void（HTTP 204）。`createPgRestKvStore` 按包装字段解包，非预期形态抛 `PG_REST_RESPONSE_INVALID`。

---

## 7. 其余模块门面（认证 / 实时推送 / AI / 关系型）

四个模块的门面均由 `new XxxService(app)` 创建，底层复用官方实例，方法签名与返回值沿用官方契约（认证为 `{ data, error }`，关系型为 PostgREST 响应）。

### 认证服务（AuthService）

`AuthService` 收口官方 GoTrue 客户端的全部认证能力，签名与返回沿用官方 `{ data, error }`。`new AuthService(app)`，底层客户端经 `auth.client` 可取。

| 分类 | 方法 |
|---|---|
| 注册与登录 | `signUp`、`signInWithPassword`、`signInWithOtp`、`verifyOtp`、`resend`、`signInAnonymously`、`signInWithOAuth`、`signInWithOpenId`、`signInWithCustomTicket`、`signInWithIdToken`、`exchangeCodeForSession` |
| 会话 | `setSession`、`getSession`、`getUser(jwt?)`、`refreshSession`、`signOut`、`onAuthStateChange`、`getClaims(jwt?)` |
| 用户与身份源 | `updateUser`、`resetPasswordForEmail`、`linkIdentity`、`unlinkIdentity`、`getUserIdentities` |
| 多因素 | `auth.mfa`（官方 MFA 子门面，含 enroll/challenge/verify/list/assuranceLevel/unenroll） |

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

`AIService` 收口 `app.ai()`，模型实例与 Bot 均为官方对象，`generateText` / `streamText` / `generateImage` / `sendMessage` 按官方文档使用。

| 接口 | 参数 | 返回值 | 用途 |
|---|---|---|---|
| `ai.createModel(model, options?)` | `model: string`（官方 GroupName）, `options?` | `ChatModelInstance` | 创建对话模型 |
| `ai.createImageModel(provider)` | `provider: string`（如 `hunyuan-image`） | 官方图像模型 | 创建图像生成模型 |
| `ai.registerFunctionTool(tool)` | 官方函数工具定义 | `void` | 注册可被大模型调用的函数工具 |
| `ai.registerModel(name, model)` | `name: string`, `model` | `void` | 注册自定义模型 |
| `ai.bot` | — | `BotInstance` | 官方 Bot（Agent）子门面 |

```ts
import { AIService } from 'cloudsdkone'
const ai = new AIService(app)
const model = ai.createModel('cloudbase')
const result = await model.generateText({ model: 'hunyuan-v3', messages: [{ role: 'user', content: '你好' }] })
```

注：图像生成仅限服务端（Node.js）环境。

### 关系型门面（RdbService）

`RdbService` 收口 `app.rdb()` 的 PostgREST 表级 CRUD。`from(table)` 返回官方查询构建器，`select` / `insert` / `upsert` / `update` / `delete` 及过滤/修饰符（`eq/neq/gt/gte/lt/lte/in/like/is/order/limit/range/single/maybeSingle`）均沿用官方 API。与第 6 章的 `pg` 直连并存：门面走 SDK，直连走 Node 驱动。

```ts
import { RdbService } from 'cloudsdkone'
const rdb = new RdbService(app)
const { data, error } = await rdb.from('notes').select('*').eq('status', 'active').order('createdAt')
```

### 仍直调官方的能力

数据模型、云托管等非六模块能力直接从 `app` 调用：

```ts
const orm = app.models
await app.callContainer({ name: 'web', method: 'POST', path: '/deploy', data: {} })
```

官方类型从主入口转出：

```ts
import type {
    Result, SafeResult, ICloudbaseError, CloudbaseErrorLike,
    ICloudbaseConfig, ICloudbase, CloudbaseClient,
    AuthCapability, DatabaseCapability, FunctionsCapability,
    StorageCapability, RealtimeCapability,
    AuthClientInstance, AIInstance, ChatModelInstance, ImageModelInstance, BotInstance,
    RealtimeChannel, RdbClient, RdbTableName,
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
- **云函数**：Node 端使用 js-sdk v4 的内置 Node 适配器（由本包 `CloudBaseApp` 在 Node 入口初始化），以官方调用者身份 `uid` / `customUserId` 作为授权依据；`openId` / `appId` 仅作微信侧标识，不单独用于授权。`getEndUserInfo` / `queryUserInfo` 的结果不要直接返回客户端。
- **小程序**：天然免登录，云函数内从调用上下文读取 `WX_OPENID` 等；本包 `getWechatMiniContext` 只读取身份三元组，不读取密钥类变量。
- **自定义登录**：私钥只放服务端配置 `CloudBaseConfig.credentials`，映射为官方 `private_key` / `private_key_id` / `env_id`；签发 ticket 后才交给可信客户端换票。

### 云函数调用规范

- 事件函数保持 `exports.main(event, context)` 形态；HTTP 函数监听 9000 端口并附 `scf_bootstrap`。两者不可混用，函数类型创建后不可修改。
- 从 Web 或云函数调用事件函数使用官方 `callFunction`；调用前用本包 `sanitizeFunctionOptions` 过滤选项，避免本地字段进入底层。
- `callFunctionV4` 按文档签名返回 `Result<ICallFunctionResponse<T>>`：先判 `error === null`，再读 `data.result`；失败分支用 `CloudBaseSdkError.is()` 收窄可取到 `requestId`。`callback` 是官方第二参数，不作为 `options` 字段传入。
- HTTP 访问是事件函数的网关配置（另由网关管理工具配置），不是 HTTP 函数本身；匿名访问前须确认访问路径已创建且函数安全规则允许。
- 云函数通过环境变量注入配置，禁止硬编码密钥。本包不封装部署流程，函数创建与部署按 CloudBase MCP 或 CLI 规范执行。

---

## 9. 错误处理约定

- 本包能力失败统一抛 `CloudBaseSdkError`（主入口）或 `PgSdkError`（PG 入口），含 `code`、`category`、`message`；`callFunctionV4` 是例外，失败以 `Result` 的 `error` 分支返回而不抛出。
- 官方 API 返回 `Result<T,E>` 时按官方契约判别 `error`，不要与本包错误形状混用；`callFunctionV4` 的失败分支实例为 `CloudBaseSdkError`，可用 `CloudBaseSdkError.is()` 收窄。
- 生产模式下 `toJSON()` 泛化 `message` 并剔除堆栈与内部明细；`PgSdkError` 的 `cause` 亦不携带原始错误。
- `withRetry` 只对 network/system 类错误重试；写操作默认不重试，避免重复副作用。

---

## 10. 本地验证

仓库自带类型检查与单元测试，统一使用 pnpm 执行：

```bash
pnpm install
pnpm run typecheck
pnpm test
```

`pnpm test` 使用 vitest 的 verbose 输出，逐项列出每个用例的通过或失败。测试只覆盖本包纯函数，不连接 CloudBase 环境；官方 SDK 在测试中通过 mock 隔离。

---

## 11. 架构决策：六模块完整门面

### 背景

本包是 `cloudfunctionone` 通过 pnpm workspace 引用的内部 SDK。验收要求为「完全遵循 CloudBase Web v4 官方文档、无任何遗漏」，故对六个模块（认证、文档数据库、实时推送、关系型、云存储、AI）全部提供门面，统一实例入口、参数校验与类型转出；消费端只依赖本包，不散落直调官方 API。

### 决策

- 六模块门面（AuthService / DatabaseService / RealtimeService / RdbService / BucketStorageService / AIService）统一收口官方实例，方法签名与返回值沿用官方契约，不重复实现官方逻辑。
- 云存储采用官方 V4 Bucket API（`app.storage.from`），不保留基于已废弃 `uploadFile`/`getTempFileURL`/`deleteFile` 的传统存储与图片处理。
- 会话与选项适配（`adaptSession`/`toOfficialSession` 等）仍由 `adapters` 的纯函数提供，供口径转换使用。
- Node 专用 PostgreSQL 直连单独放在 `./modules/pg` 入口，与关系型 SDK 门面（`RdbService`）并存：前者走 `pg` 驱动，后者走官方 PostgREST，避免云函数产物拉入 `pg` 驱动。
- 锁定 `@cloudbase/js-sdk@4.1.0-beta.4`：这是唯一同时具备 rdb/realtime/ai/storage.from 全部 v4 能力的版本；稳定版 4.0.0 缺少这些能力，故暂用 v4 系列最新的预发布版。不引入已停止维护的 `@cloudbase/node-sdk`。

### 约束

- 所有密钥经配置注入，只存内存，不落盘；配置快照一律脱敏。
- 写入类操作默认不重试，避免重复副作用；重试仅用于网络与系统类瞬时错误。
- 数据库与存储的最终权限由云端安全规则决定，本包校验只提供前置反馈。
- 治理 Store 的条件更新必须在单条原子操作内完成，禁止先读后写。
