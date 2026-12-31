/**
 * CloudBase 应用实例管理器：封装 SDK 初始化、凭证内存存储与 LRU 实例缓存。
 * 复用约定：所有能力模块通过 CloudBaseApp.getInstance 获取同一底层 app，禁止各自 init。
 * 关键约束：secretId/secretKey 仅由配置注入不落盘；auth 实例必须同步获取，禁止 await；
 * 销毁实例时联动登出与实时频道清理，避免连接泄漏。
 */
import cloudbase from '@cloudbase/js-sdk'
import { CloudBaseSdkError } from './errors'
import { isRecord } from './guards'
import { buildInitOptions } from './init-options'
import { createInstanceCache, type InstanceCache } from './instance-cache'
import { clearAllMemoryStorage, createPersistentStorage } from './memory-storage'
import { toSdkContext } from './wechat-context'
import type { CloudBaseConfig, DatabaseConfig, ICallFunctionResponse, ISendTemplateNotificationResult, ITemplateNotifyReq, ParseContextResult, Result } from '../types'
import { normalizeFunctionResponse, sanitizeFunctionOptions } from '../adapters/functions'

/** getConfig 允许透出的 auth 字段白名单：扩展字段可能含令牌或自定义头，一律过滤 */
const SAFE_AUTH_KEYS = new Set([
    'detectSessionInUrl', 'persistSession', 'autoRefreshToken', 'flowType', 'emitEvent',
])

/** 底层 SDK 应用实例类型：v4 已声明 storage 入口，直接复用官方类型 */
export type SdkApp = ReturnType<typeof cloudbase.init>
/** 底层 Auth 实例类型：v4 的 auth 为函数，返回 GoTrue App */
export type SdkAuth = ReturnType<SdkApp['auth']>
/** 底层数据库实例类型 */
export type SdkDatabase = ReturnType<SdkApp['database']>

/** 为底层调用附加本地超时：超时后拒绝等待并归一为 SDK 错误，避免永久挂起 */
async function withLocalTimeout<T>(pending: Promise<T> | T, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        return await Promise.race([
            Promise.resolve(pending),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    reject(new CloudBaseSdkError('FUNCTION_TIMEOUT', 'functions', '云函数调用超时'))
                }, timeoutMs)
            }),
        ])
    } finally {
        if (timer !== undefined) clearTimeout(timer)
    }
}

/** 把官方非泛型响应收窄为带结果类型的 V4 响应视图（仅保留官方字段） */
function toFunctionResponse<T>(response: cloudbase.functions.ICallFunctionResponse): ICallFunctionResponse<T> {
    return {
        ...(response.requestId === undefined ? {} : { requestId: response.requestId }),
        result: response.result as T | undefined,
        ...(response.code === undefined ? {} : { code: response.code }),
        ...(response.message === undefined ? {} : { message: response.message }),
    }
}

/** 延迟创建实例缓存：淘汰回调需要引用 CloudBaseApp.destroy，不能在模块顶层初始化 */
let instanceCache: InstanceCache<CloudBaseApp> | null = null
function getCache(): InstanceCache<CloudBaseApp> {
    if (instanceCache === null) {
        instanceCache = createInstanceCache(10, (instance): void => {
            void instance.destroy().catch((error: unknown) => {
                console.warn('[cloudbase] LRU 淘汰实例清理失败', CloudBaseSdkError.from(error).code)
            })
        })
    }
    return instanceCache
}

/**
 * CloudBase 应用实例管理器（单例 + LRU 淘汰）。
 * 【安全设计说明】密钥仅来自构造配置；getConfig() 返回脱敏副本；凭证仅存内存。
 */
export class CloudBaseApp {
    private readonly cacheKey: string
    private readonly config: CloudBaseConfig
    private app: SdkApp | null = null

    private constructor(config: CloudBaseConfig, cacheKey: string) {
        this.config = config
        this.cacheKey = cacheKey
    }

    /**
     * 获取或创建实例。
     * @param config 初始化配置（Node.js 云函数环境下 env 可省略）
     * @returns CloudBaseApp 实例
     */
    static getInstance(config: CloudBaseConfig): CloudBaseApp {
        const cache = getCache()
        const key = cache.buildKey(config)
        const cached = cache.get(key)
        if (cached) return cached
        const app = new CloudBaseApp(config, key)
        app.initApp()
        cache.set(key, app)
        return app
    }

    /** 取最近访问/创建的实例，未初始化时返回 null（用于脱离显式配置的场景） */
    static getMostRecentInstance(): CloudBaseApp | null {
        return getCache().mostRecent() ?? null
    }

    /** 初始化底层 v4 SDK（同步） */
    private initApp(): void {
        const storage = createPersistentStorage(this.config.persistence ?? 'local', this.config.env ?? '')
        this.app = cloudbase.init(buildInitOptions(this.config, storage))
    }

    /** 获取底层 SDK 应用实例（同步） */
    get raw(): SdkApp {
        if (!this.app) {
            throw new CloudBaseSdkError('APP_NOT_INITIALIZED', 'system', 'CloudBaseApp 尚未初始化，请先调用 getInstance()')
        }
        return this.app
    }

    /**
     * 同步获取 Auth 实例：v4 的 auth 为工厂函数，调用后返回 GoTrue App。
     * 【关键约束】每次从同一 app 取实例，避免重复创建会话状态；取得后直接调用其方法。
     */
    getAuth(): SdkAuth {
        const auth = this.raw.auth()
        if (!auth) {
            throw new CloudBaseSdkError('AUTH_UNAVAILABLE', 'auth', 'app.auth() 未初始化，无法获取 Auth 实例')
        }
        return auth
    }

    /** 同步获取已缓存的 SDK 实例，未初始化返回 null */
    getRawAppSync(): SdkApp | null {
        return this.app
    }

    /**
     * 解析云函数上下文（仅 Node 云函数环境有效），对齐 V4 字段命名。
     * @param context 云函数入口的 context 参数
     * @returns 运行时环境信息；未初始化时返回空对象
     */
    parseContext(context: Record<string, unknown>): ParseContextResult {
        const app = this.getRawAppSync()
        if (!app) return {}
        const target: unknown = app
        if (typeof target !== 'object' || target === null || !('parseContext' in target)) return {}
        const parse: unknown = Reflect.get(target, 'parseContext')
        if (typeof parse !== 'function') return {}
        const sdkContext = toSdkContext(context)
        if (sdkContext === undefined) return {}
        try {
            const result: unknown = Reflect.apply(parse, target, [sdkContext])
            return isRecord(result) ? result : {}
        } catch {
            return {}
        }
    }

    /**
     * 调用云函数，按 V4 契约返回 Result 判别联合。
     * 官方 callFunction 已按网关 statusCode 归一，本方法复用四字段归一结果判定成败，
     * 并将官方抛错（含 throw 模式）收口为失败分支；callback 按官方签名透传，不参与包装。
     */
    async callFunctionV4<T = unknown>(
        options: Record<string, unknown>,
        callback?: (err: Error | null, res: ICallFunctionResponse<T> | null) => void,
    ): Promise<Result<ICallFunctionResponse<T>>> {
        const sanitized = sanitizeFunctionOptions(options)
        const name = sanitized['name']
        if (typeof name !== 'string') {
            return {
                data: null,
                error: new CloudBaseSdkError('FUNCTION_NAME_INVALID', 'functions', '云函数名称必须为字符串'),
            }
        }
        try {
            const pending = this.raw.callFunction({ ...sanitized, name }, callback)
            const response = this.config.timeout !== undefined && Number.isFinite(this.config.timeout) && this.config.timeout > 0
                ? await withLocalTimeout(pending, this.config.timeout)
                : await pending
            const normalized = normalizeFunctionResponse<T>(response)
            if (normalized.code === null) {
                return { data: toFunctionResponse<T>(response), error: null }
            }
            return {
                data: null,
                error: new CloudBaseSdkError(normalized.code, 'functions', normalized.message ?? '云函数执行失败', {
                    requestId: normalized.requestId === '' ? undefined : normalized.requestId,
                }),
            }
        } catch (error) {
            return { data: null, error: CloudBaseSdkError.from(error) }
        }
    }

    /** 发送模板消息通知（Node 端），返回官方 `{ result, requestId }` */
    async sendTemplateNotification(
        params: ITemplateNotifyReq,
        opts?: { timeout?: number },
    ): Promise<ISendTemplateNotificationResult> {
        return this.raw.sendTemplateNotification(params, opts)
    }

    /** 获取数据库实例：配置可选，不传时由 SDK 使用默认实例与默认库 */
    getDatabase(config?: DatabaseConfig): SdkDatabase {
        return config === undefined ? this.raw.database() : this.raw.database(config)
    }

    /** 获取存储桶入口：v4 类型未声明 storage，由 SdkApp 端口补充，供 BucketStorageService 使用 */
    getStorage(): SdkApp['storage'] {
        return this.raw.storage
    }

    /** 获取不含密钥、私钥与云函数上下文的配置快照 */
    getConfig(): Omit<CloudBaseConfig, 'secretId' | 'secretKey' | 'sessionToken' | 'credentials' | 'accessKey' | 'context'> {
        const { secretId, secretKey, sessionToken, credentials, accessKey, context, auth, ...rest } = this.config
        void secretId
        void secretKey
        void sessionToken
        void credentials
        void accessKey
        void context
        void auth
        if (auth === undefined) return { ...rest }
        const safeAuth: Record<string, unknown> = {}
        for (const key of SAFE_AUTH_KEYS) {
            const value = auth[key]
            if (value !== undefined) safeAuth[key] = value
        }
        return { ...rest, auth: safeAuth }
    }

    /** 销毁实例：移除缓存并等待会话与实时频道清理完成（清理失败不影响销毁） */
    destroy(): Promise<void> {
        const cleanups: Promise<void>[] = []
        if (this.app) {
            const app = this.app
            try {
                const auth = this.getAuth()
                if (auth && typeof auth.signOut === 'function') {
                    cleanups.push(Promise.resolve(auth.signOut()).then(() => undefined).catch((error: unknown) => {
                        console.warn('[cloudbase] 销毁实例时登出失败', CloudBaseSdkError.from(error).code)
                    }))
                }
            } catch {
                // 会话清理失败不影响实例销毁
            }
            const realtime = Reflect.get(app, 'realtime')
            if (typeof realtime === 'function') {
                try {
                    const client: unknown = Reflect.apply(realtime, app, [])
                    if (isRecord(client)) {
                        const removeAll = client['removeAllChannels']
                        if (typeof removeAll === 'function') {
                            cleanups.push(Promise.resolve(Reflect.apply(removeAll, client, [])).then(() => undefined).catch((error: unknown) => {
                                console.warn('[cloudbase] 销毁实例时清理实时频道失败', CloudBaseSdkError.from(error).code)
                            }))
                        }
                    }
                } catch {
                    // 频道清理失败不影响实例销毁
                }
            }
        }
        this.app = null
        getCache().delete(this.cacheKey)
        return Promise.all(cleanups).then(() => undefined)
    }

    /** 清空所有实例缓存与内存凭证，并等待全部会话清理完成 */
    static clearAll(): Promise<void> {
        const cache = getCache()
        const snapshot = cache.values()
        cache.clear()
        return Promise.all(snapshot.map((app) => app.destroy()))
            .then(() => undefined)
            .finally(() => clearAllMemoryStorage())
    }
}
