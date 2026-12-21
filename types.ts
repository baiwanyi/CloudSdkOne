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
export type ICloudbaseUploadFileParams = cloudbase.storage.ICloudbaseUploadFileParams
export type ICloudbaseUploadFileResult = cloudbase.storage.ICloudbaseUploadFileResult
export type ICloudbaseDownloadFileParams = cloudbase.storage.ICloudbaseDownloadFileParams
export type ICloudbaseDownloadFileResult = cloudbase.storage.ICloudbaseDownloadFileResult
export type ICloudbaseDeleteFileParams = cloudbase.storage.ICloudbaseDeleteFileParams
export type ICloudbaseDeleteFileResult = cloudbase.storage.ICloudbaseDeleteFileResult
export type ICloudbaseGetTempFileURLParams = cloudbase.storage.ICloudbaseGetTempFileURLParams
export type ICloudbaseGetTempFileURLResult = cloudbase.storage.ICloudbaseGetTempFileURLResult
export type ICallFunctionOptions = cloudbase.functions.ICallFunctionOptions
/** 模板通知请求参数（Node 端） */
export type ITemplateNotifyReq = cloudbase.ITemplateNotifyReq
/** 云函数调用响应：对齐 V4 的 { requestId, result, code, message } 形状 */
export interface ICallFunctionResponse<T = unknown> {
    requestId?: string
    result?: T
    code?: string
    message?: string
    /** 官方是否返回 result 键：2xx 成功分支恒带该键，失败分支不带，用于区分 result 为 null 的成功 */
    hasResult?: boolean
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
    /** 环境 ID（必填） */
    env: string
    /** Publishable Key，前端免密访问使用 */
    accessKey?: string
    /** 腾讯云 SecretId，服务端使用 */
    secretId?: string
    /** 腾讯云 SecretKey，服务端使用 */
    secretKey?: string
    /** 临时凭证会话令牌：使用 STS 临时密钥时必须同时提供 */
    sessionToken?: string
    /** 地域，默认 ap-shanghai */
    region?: string
    /** 接入模式：GATEWAY 走官方网关（推荐），CLOUD_API 为旧路径 */
    endPointMode?: 'GATEWAY' | 'CLOUD_API'
    /** 认证模式：supabase（默认）下业务错误返回对象，cloudbase 下默认抛错 */
    authMode?: AuthMode
    /** 业务错误是否抛错：显式设置优先于 authMode 推导；缺省时 cloudbase 为 true、supabase 为 false */
    throw?: boolean
    /** 请求超时毫秒数 */
    timeout?: number
    /** 错误信息语言 */
    lang?: 'zh-CN' | 'en-US'
    /** 认证行为配置（对齐官方 GoTrue 初始化参数） */
    auth?: {
        detectSessionInUrl?: boolean
        persistence?: 'local' | 'session' | 'none'
        /** 是否自动刷新令牌，默认 true */
        autoRefreshToken?: boolean
        /** OAuth 流程类型：implicit（默认）或 pkce */
        flowType?: 'implicit' | 'pkce'
        /** 会话变化是否触发事件，默认 true */
        emitEvent?: boolean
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

/** 事务执行选项 */
export interface TransactionOptions {
    /** 事务冲突最大重试次数，默认 3 */
    times?: number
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

// ── 实时数据推送（DatabaseService 监听契约） ──

/** 单条变更详情：对齐官方 ISingleDBEvent */
export interface RealtimeDocChange<T = Record<string, unknown>> {
    type: string
    doc: T
    oldDoc?: T
    id?: string
    dataType?: string
    updatedFields?: Record<string, unknown>
    removedFields?: string[]
}

/** 实时变更载荷：对齐官方 ISnapshot（id/docs/docChanges/type） */
export interface RealtimeChange<T = Record<string, unknown>> {
    id?: number
    docs: T[]
    docChanges?: Array<RealtimeDocChange<T>>
    dataType?: string
    type?: string
}

/** 实时监听选项 */
export interface RealtimeWatchOptions<T = Record<string, unknown>> {
    onChange: (change: RealtimeChange<T>) => void
    onError?: (error: unknown) => void
}

/** 实时监听器契约 */
export interface RealtimeListener {
    close: () => void
}

// ── 存储上传策略（validateUploadPolicy 的契约） ──

/** 浏览器 File/Blob 的结构化约束，避免 SDK 类型依赖 DOM */
export interface BlobLike {
    readonly size: number
    readonly type?: string
}

/** 上传内容：字节数组/文本/浏览器 Blob/本地路径对象（Buffer 为 Uint8Array 子类） */
export type FileBody = Uint8Array | string | BlobLike | { filePath: string }

/** 上传选项：cloudPath 与内容二选一，白名单由 validateUploadPolicy 校验 */
export interface UploadOptions {
    cloudPath: string
    filePath?: FileBody
    fileBody?: FileBody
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
