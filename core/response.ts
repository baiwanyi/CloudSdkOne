/**
 * 通用响应归一化：列表结果提取与 { data, error } 包络解包。
 * 复用约定：数据模型、聚合及动态调用统一复用本模块，避免各自重复实现「校验结构 → 抛 error → 取 data」；
 * 错误对象统一交给 errors.ts 的 CloudBaseSdkError.from 归一。
 * 关键约束：数组元素逐项收窄为记录；解包要求 data 键确实存在；error 与业务 code 双向判失败，避免静默吞错。
 */
import { CloudBaseSdkError } from './errors'
import { readDataArray, readNumber, isRecord } from './guards'
import type { ErrorCategory } from '../types'

/**
 * 归一化分页列表结果。
 * @param result 未知响应
 * @param numericKeys 需要透传的数值字段名（如 total、count）
 * @returns 含 data 数组与可选数值字段的普通对象
 */
export function toPaginatedList<T extends { data: Array<Record<string, unknown>> }>(
    result: unknown,
    numericKeys: readonly string[] = [],
): T {
    const output: Record<string, unknown> = { data: readDataArray(result) }
    for (const key of numericKeys) {
        const value = readNumber(result, key)
        if (value !== undefined) {
            output[key] = value
        }
    }
    return output as T
}

/**
 * 提取响应中的失败信号：error 为官方 `{ data, error }` 契约，code 为部分底层返回的业务码。
 * 两者非空都判失败，避免任一单查导致错误被归一为成功空结果。
 */
export function responseFailure(response: Record<string, unknown>): CloudBaseSdkError | null {
    const error = response['error']
    if (error !== undefined && error !== null) return CloudBaseSdkError.from(error)
    const code = response['code']
    if (typeof code === 'string' && code.trim().length > 0) {
        return CloudBaseSdkError.from({
            code,
            message: typeof response['message'] === 'string' ? response['message'] : `响应含业务错误码 ${code}`,
            ...(typeof response['requestId'] === 'string' ? { requestId: response['requestId'] } : {}),
        })
    }
    return null
}

/** 将 SDK 的 { data, error } 响应解包为 data；结构无效、含 error 或业务 code 时抛出 */
export function unwrapData<T>(response: unknown, category: ErrorCategory = 'unknown'): T {
    if (!isRecord(response)) {
        throw new CloudBaseSdkError('INVALID_RESPONSE', category, 'SDK 返回结构无效')
    }
    const failure = responseFailure(response)
    if (failure !== null) throw failure
    if (!('data' in response)) {
        throw new CloudBaseSdkError('INVALID_RESPONSE', category, 'SDK 返回结构无效')
    }
    return response['data'] as T
}
