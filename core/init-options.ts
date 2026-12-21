/**
 * CloudBase 初始化配置组装：把公开配置映射为官方 v4 SDK 的 init 入参。
 * 复用约定：buildInitOptions 为纯函数，由 CloudBaseApp 在初始化时调用，便于单测覆盖。
 * 关键约束：v4 类型未声明的凭证与上下文经 Reflect 注入；凭证零落盘依赖注入的 storage。
 */
import cloudbase from '@cloudbase/js-sdk'
import type { CloudBaseConfig } from '../types'

/** 凭证内存存储契约：异步方法与官方 SimpleStorage 对齐，同步方法供无 async 上下文使用 */
export interface MemoryStorage {
    mode: string
    getItem: (key: string) => Promise<string | null>
    setItem: (key: string, value: string) => Promise<void>
    removeItem: (key: string) => Promise<void>
    clear: () => void
    getItemSync: (key: string) => string | null
    setItemSync: (key: string, value: string) => void
    removeItemSync: (key: string) => void
}

/** 初始化入参：官方 v4 声明的子集，加上运行时注入的凭证与上下文字段 */
export type InitOptions = cloudbase.ICloudbaseConfig & Record<string, unknown>

/**
 * 组装 SDK 初始化参数。
 * @param config 公开配置
 * @param memoryStorage 内存凭证存储
 * @returns 可直接传给 cloudbase.init 的对象
 */
export function buildInitOptions(
    config: CloudBaseConfig,
    memoryStorage: MemoryStorage,
): InitOptions {
    const options: InitOptions = {
        ...(config.env ? { env: config.env } : {}),
        ...(config.region ? { region: config.region } : {}),
        ...(config.timeout !== undefined ? { timeout: config.timeout } : {}),
        persistence: config.persistence ?? 'local',
    }
    Reflect.set(options, 'storage', memoryStorage)
    if (config.secretId) Reflect.set(options, 'secretId', config.secretId)
    if (config.secretKey) Reflect.set(options, 'secretKey', config.secretKey)
    if (config.sessionToken) Reflect.set(options, 'sessionToken', config.sessionToken)
    if (config.accessKey) Reflect.set(options, 'accessKey', config.accessKey)
    if (config.credentials) {
        Reflect.set(options, 'credentials', {
            private_key: config.credentials.privateKey,
            private_key_id: config.credentials.privateKeyId,
            env_id: config.credentials.envId,
        })
    }
    Reflect.set(options, 'endPointMode', config.endPointMode ?? 'GATEWAY')
    if (config.authMode) Reflect.set(options, 'authMode', config.authMode)
    if (config.throw !== undefined) Reflect.set(options, 'throw', config.throw)
    if (config.debug !== undefined) Reflect.set(options, 'debug', config.debug)
    if (config.useWxCloud !== undefined) Reflect.set(options, 'useWxCloud', config.useWxCloud)
    const authOptions: Record<string, unknown> = {
        detectSessionInUrl: config.auth?.detectSessionInUrl ?? true,
    }
    if (config.auth?.persistSession !== undefined) authOptions['persistSession'] = config.auth.persistSession
    if (config.auth?.autoRefreshToken !== undefined) authOptions['autoRefreshToken'] = config.auth.autoRefreshToken
    if (config.auth?.flowType !== undefined) authOptions['flowType'] = config.auth.flowType
    if (config.auth?.emitEvent !== undefined) authOptions['emitEvent'] = config.auth.emitEvent
    Reflect.set(options, 'auth', authOptions)
    if (config.lang) Reflect.set(options, 'lang', config.lang)
    if (config.context) Reflect.set(options, 'context', config.context)
    return options
}
