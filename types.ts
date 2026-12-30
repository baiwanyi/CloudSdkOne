/**
 * CloudBase SDK 公共类型契约：薄封装自定义契约 + 官方 v4 类型转出。
 * 复用约定：云函数、Result、AuthMode 等官方类型从主包及 types 子路径转出，
 * 官方未导出的错误契约按 v4 的 { data, error } 形状在本文件定义。
 * 关键约束：外部返回先落 unknown 再经守卫收窄；自定义错误分类不覆盖官方错误契约。
 */
import cloudbase from '@cloudbase/js-sdk'
import type { AuthMode, Result, SafeResult } from '@cloudbase/js-sdk/types'

// ── 官方 v4 类型转出：主包命名空间 ──

export type ICloudbaseConfig = cloudbase.ICloudbaseConfig
export type ICallFunctionOptions = cloudbase.functions.ICallFunctionOptions
/** 模板通知请求参数（Node 端） */
export type ITemplateNotifyReq = cloudbase.ITemplateNotifyReq
/** 文档数据库实例配置：对齐官方 app.database({ instance, database }) */
export interface DatabaseConfig {
    /** 实例 ID，省略时使用默认实例 */
    instance?: string
    /** 数据库名，省略时使用默认数据库 */
    database?: string
}

/** 自定义登录票据创建选项（Node.js 服务端） */
export interface CreateTicketOptions {
    /** 刷新间隔（毫秒），默认 3600000 */
    refresh?: number
    /** 过期时间戳（毫秒），默认 7 天后 */
    expire?: number
}

/** 模板通知响应：对齐官方文档 `{ result, requestId }` 输出 */
export interface ISendTemplateNotificationResult {
    result?: unknown
    requestId?: string
}

/** 云函数调用响应：对齐 V4 的 { requestId, result, code, message } 形状 */
export interface ICallFunctionResponse<T = unknown> {
    requestId?: string
    result?: T
    code?: string
    message?: string
}
export type { AuthMode, Result, SafeResult }

// ── v4 未导出的通用契约：按官方 { data, error } 响应形状定义 ──

/** 官方错误形状 */
export interface ICloudbaseError extends Error {
    code?: string
    requestId?: string
}
export type CloudbaseErrorBrand = ICloudbaseError
export type CloudbaseErrorLike = Pick<ICloudbaseError, 'code' | 'message'>
export type ICloudbase = cloudbase.app.App
export type CloudbaseClient = cloudbase.app.App
export type AuthCapability = cloudbase.auth.App
export type DatabaseCapability = cloudbase.database.App
export type FunctionsCapability = Pick<cloudbase.app.App, 'callFunction'>
export type StorageCapability = cloudbase.app.App['storage']
export type RealtimeCapability = ReturnType<cloudbase.app.App['realtime']>

// ── 框架初始化配置：官方配置的公开子集 + 自定义私有字段 ──

/** CloudBase 初始化配置：字段集保持框架公开契约，映射由 core/init-options 负责 */
export interface CloudBaseConfig {
    /** 环境 ID；Node.js 云函数环境下可不传，由 SDK 自动使用当前环境 */
    env?: string
    /** Publishable Key，前端免密访问使用 */
    accessKey?: string
    /** 网关接入方式：public 走公网网关，vpc 走内网网关；缺省时 SCF/CBF 环境由 SDK 自动选择 vpc */
    access?: 'public' | 'vpc'
    /** 腾讯云 SecretId，服务端使用 */
    secretId?: string
    /** 腾讯云 SecretKey，服务端使用 */
    secretKey?: string
    /** 临时凭证会话令牌：使用 STS 临时密钥时必须同时提供 */
    sessionToken?: string
    /** 地域，默认 ap-shanghai */
    region?: string
    /** 接入模式：默认 CLOUD_API（Web 端 auth 的 x-supabase-api-version 头仅该域名允许）；GATEWAY 走官方网关 */
    endPointMode?: 'GATEWAY' | 'CLOUD_API'
    /** 认证模式：supabase（默认）下业务错误返回对象，cloudbase 下默认抛错 */
    authMode?: AuthMode
    /** 业务错误是否抛错：显式设置优先于 authMode 推导；缺省时 cloudbase 为 true、supabase 为 false */
    throw?: boolean
    /** 请求超时毫秒数 */
    timeout?: number
    /** 错误信息语言 */
    lang?: 'zh-CN' | 'en-US'
    /** 登录态存储位置，默认 local（对齐官方通用参数） */
    persistence?: 'local' | 'session' | 'none'
    /** 是否打开调试日志（含 GoTrue 调试日志） */
    debug?: boolean
    /** 微信小程序 signInWithOpenId / signInWithPhoneAuth 是否经微信云开发发送请求 */
    useWxCloud?: boolean
    /** 认证行为配置：显式字段保留类型约束，其余字段原样透传给官方 GoTrue 初始化 */
    auth?: {
        detectSessionInUrl?: boolean | ((url: URL, params: Record<string, string>) => boolean)
        /** 是否把登录态写入本地存储，显式设置后优先于 persistence */
        persistSession?: boolean
        /** 是否自动刷新令牌，默认 true */
        autoRefreshToken?: boolean
        /** OAuth 流程类型：implicit（默认）或 pkce */
        flowType?: 'implicit' | 'pkce'
        /** 会话变化是否触发事件，默认 true */
        emitEvent?: boolean
        /** 扩展字段（如 storageKey/queryParams 等）原样透传，由官方 SDK 解释 */
        [key: string]: unknown
    }
    /** 自定义登录私钥（服务端签发 ticket 使用），字段名在组装时映射为官方 snake_case */
    credentials?: {
        privateKey: string
        privateKeyId: string
        envId: string
    }
    /** 函数型云托管上下文，用于免签名调用 */
    context?: Record<string, unknown>
}

/** 云函数上下文解析结果：对齐 V4 parseContext 的字段命名 */
export interface ParseContextResult {
    memory_limit_in_mb?: number
    time_limit_in_ms?: number
    request_id?: string
    environ?: Record<string, unknown>
    function_version?: string
    function_name?: string
    namespace?: string
    [key: string]: unknown
}

// ── 统一错误分类与响应（框架自定义，不覆盖官方错误契约） ──

/** 错误分类：用于统一重试策略与上层错误映射 */
export type ErrorCategory =
    | 'auth'
    | 'database'
    | 'storage'
    | 'functions'
    | 'ai'
    | 'network'
    | 'validation'
    | 'permission'
    | 'system'
    | 'unknown'

/** 对外统一错误结构，生产环境不返回堆栈；用 type 别名以获得隐式索引签名，满足官方 ICloudbaseError.toJSON 契约 */
export type CloudBaseErrorResponse = {
    code: string
    category: ErrorCategory
    message: string
    requestId?: string
    stack?: string
}

// ── 文档数据库DTO（DatabaseService 的公开契约） ──

/** 排序方向 */
export type OrderByDirection = 'asc' | 'desc'

/** 查询条件：字段名到值或操作符表达式的映射 */
export type QueryCondition = Record<string, unknown>

/** 文档 ID：官方支持字符串与数字 */
export type DocumentId = string | number

/** 查询比较/逻辑操作符名（对应 db.command 的查询类操作符） */
export type QueryOperator =
    | 'eq' | 'neq' | 'lt' | 'lte' | 'gt' | 'gte'
    | 'in' | 'nin' | 'and' | 'or' | 'not' | 'nor'
    | 'exists' | 'mod' | 'all' | 'elemMatch' | 'size'

/** 字段更新操作符名（对应 db.command 的更新类操作符） */
export type UpdateOperator =
    | 'set' | 'inc' | 'mul' | 'remove' | 'push' | 'pull'
    | 'pop' | 'unshift' | 'shift' | 'pullAll' | 'addToSet'
    | 'min' | 'max' | 'rename' | 'bit'

/** 地理位置查询选项（对齐 IGeoNearOptions/IGeoWithinOptions/IGeoIntersectsOptions） */
export interface GeoNearOptions {
    geometry: unknown
    maxDistance?: number
    minDistance?: number
}
export interface GeoWithinOptions {
    geometry: unknown
}
export interface GeoIntersectsOptions {
    geometry: unknown
}

/** 新增文档结果：官方 AddRes 含 id/ids/insertedIds/requestId */
export interface AddResult {
    id?: string
    ids?: string[]
    insertedIds?: string[]
    requestId?: string
}

/** 单条/列表查询结果：官方 GetRes 含 data/requestId，集合查询另含 total */
export interface GetResult<T = Record<string, unknown>> {
    data: T[]
    total?: number
    requestId?: string
}

/** 覆盖写入结果：官方 SetRes 含 updated/upsertedId/requestId */
export interface SetResult {
    updated?: number
    created?: number
    upsertedId?: string
    requestId?: string
}

/** 更新结果：官方 UpdateRes 含 updated/upsertedId/requestId */
export interface UpdateResult {
    updated: number
    upsertedId?: string
    requestId?: string
}

/** 删除结果：官方 RemoveRes 含 deleted/requestId */
export interface RemoveResult {
    deleted: number
    requestId?: string
}

/** 计数结果：官方 CountRes 含 total/requestId */
export interface CountResult {
    total: number
    requestId?: string
}

/** 事务内文档引用：对齐官方 ITransactionDocument */
export interface TransactionDocument {
    get(): Promise<GetResult>
    create(data: Record<string, unknown>): Promise<unknown>
    set(data: Record<string, unknown>): Promise<SetResult>
    update(data: Record<string, unknown>): Promise<UpdateResult>
    remove(): Promise<RemoveResult>
}

/** 事务内集合引用：对齐官方 ITransactionCollection */
export interface TransactionCollection {
    doc(id: string): TransactionDocument
}

/** 事务对象：对齐官方 ITransaction（显式 commit/rollback/get） */
export interface TransactionHandle {
    collection(name: string): TransactionCollection
    commit(): Promise<void>
    rollback(reason?: unknown): Promise<void>
}

/** 聚合结果：官方 aggregate().end() 返回 { data, requestId } */
export interface AggregateResult<T = Record<string, unknown>> {
    data: T[]
    requestId?: string
}

/** 聚合阶段名：与官方 IAggregate 阶段一一对应 */
export type AggregateStage =
    | 'match' | 'group' | 'sort' | 'project'
    | 'limit' | 'skip' | 'lookup' | 'unwind'
    | 'addFields' | 'replaceRoot' | 'count' | 'geoNear'
    | 'bucket' | 'bucketAuto' | 'sample' | 'sortByCount'

// ── 存储上传类型：官方 v4 上传契约与上传策略校验契约分离 ──

/** 浏览器 File/Blob 的结构化约束，避免 SDK 类型依赖 DOM */
export interface BlobLike {
    readonly size: number
    readonly type?: string
}

/** 官方 Bucket 文件 API：从 init 结果推导，避免重复声明官方类型 */
type StorageBucketApi = ReturnType<ReturnType<typeof cloudbase.init>['storage']['from']>

/** 官方 v4 上传内容：对齐 app.storage.from(bucket).upload 的 body 参数 */
export type FileBody = Parameters<StorageBucketApi['upload']>[1]

/** 官方 v4 上传选项：对齐 app.storage.from(bucket).upload 的 options 参数 */
export type UploadOptions = NonNullable<Parameters<StorageBucketApi['upload']>[2]>

/** 上传策略校验的内容：字节数组/文本/浏览器 Blob/本地路径对象（Buffer 为 Uint8Array 子类） */
export type UploadPolicyBody = Uint8Array | string | BlobLike | { filePath: string }

/** 上传策略校验选项：cloudPath 与内容二选一，白名单由 validateUploadPolicy 校验 */
export interface UploadPolicyOptions {
    cloudPath: string
    filePath?: UploadPolicyBody
    fileBody?: UploadPolicyBody
    headers?: Record<string, string>
    mimeType?: string
    size?: number
    onUploadProgress?: (progress: { loaded: number; total: number }) => void
}

/** 存储安全配置：上传路径与类型白名单 */
export interface StorageSecurityConfig {
    allowedMimeTypes?: string[]
    allowedExtensions?: string[]
    maxFileSize?: number
    maxSignedExpiry?: number
}
