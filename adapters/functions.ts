/**
 * 云函数薄适配：官方选项字段白名单、连接器方法白名单与 V4 响应归一。
 * 复用约定：纯函数，消费端在调用官方 callFunction / apis 前后使用；响应归一按 V4 四字段口径。
 * 关键约束：仅透传官方字段，本地选项（callback/retry 等）不得进入底层；
 * 归一保留 2xx 成功语义——含 result 即成功，缺失 result 且带 code/message 判为失败。
 */
import { CloudBaseSdkError } from '../core'
import type { ICallFunctionResponse } from '../types'

/** 官方 callFunction 接受的字段白名单：对齐 V4（含函数型云托管的 type/method/path/header） */
const FUNCTION_OPTION_KEYS = ['name', 'data', 'type', 'method', 'path', 'header', 'parse', 'query', 'search'] as const

/** APIs 连接器允许的方法白名单 */
const CONNECTOR_METHODS = new Set(['get', 'post', 'put', 'delete', 'head', 'patch', 'request'])

/** 过滤云函数选项：只保留官方字段 */
export function sanitizeFunctionOptions(options: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    for (const key of FUNCTION_OPTION_KEYS) {
        if (options[key] !== undefined) result[key] = options[key]
    }
    return result
}

/** V4 云函数归一响应：恒定四字段，成功带 result，失败带 code/message */
export interface NormalizedFunctionResponse<T = unknown> {
    readonly requestId: string
    readonly result: T | null
    readonly code: string | null
    readonly message: string | null
}

/**
 * 按 V4 口径归一云函数响应。
 * 判定沿用网关语义：官方 2xx 成功分支恒带 result 键（值可为 null/undefined），
 * 失败分支不带 result 键；因此以 hasResult 为准，避免把 result 为 null 的成功误判为失败。
 */
export function normalizeFunctionResponse<T = unknown>(response: ICallFunctionResponse<T>): NormalizedFunctionResponse<T> {
    const requestId = typeof response.requestId === 'string' ? response.requestId : ''
    const result = response.result
    const succeeded = response.hasResult === true
        || (response.hasResult !== false && result !== null && result !== undefined)
    if (succeeded) {
        return { requestId, result: result ?? null, code: null, message: null }
    }
    return {
        requestId,
        result: null,
        code: typeof response.code === 'string' ? response.code : 'FUNCTION_FAILED',
        message: typeof response.message === 'string' ? response.message : null,
    }
}

/** 校验 APIs 连接器方法白名单 */
export function validateConnectorMethod(method?: string): string {
    const normalized = (method ?? 'post').trim().toLowerCase()
    if (!CONNECTOR_METHODS.has(normalized)) {
        throw new CloudBaseSdkError('CONNECTOR_METHOD_INVALID', 'functions', `不支持的连接器方法: ${method ?? ''}`)
    }
    return normalized
}
