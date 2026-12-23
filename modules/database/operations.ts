/**
 * 数据库读写执行与结果归一：把「读重试、写不重试」、业务错误码处理与返回结构收窄集中到一处。
 * 复用约定：QueryBuilder / CollectionHandle / DocumentHandle 的同名方法统一委托本模块，
 * 三类句柄只保留链式构造与参数校验，避免 get/count/remove 各写一遍。
 * 关键约束：写操作绝不重试——重试 update/remove/set 会产生重复副作用或误删；
 * 响应顶层含非空业务 code 或非空 error 时抛出 CloudBaseSdkError，不归一为静默空结果；
 * 结果字段缺失时按 0 处理（保守语义：视为「未命中」而非成功）。
 */
import { call } from './chain'
import type { AggregateResult, CountResult, GetResult, RemoveResult, SetResult, UpdateResult } from '../../types'
import type { Chain } from './chain'
import { CloudBaseSdkError, isRecord, readDataArray, readNumber, readString, withRetry } from '../../core'

/** 检查响应体失败信号：非空 error 或顶层/ data 中的业务 code 都按失败抛出，避免被归一为“空结果成功” */
function assertNoFailureCode(raw: unknown): void {
    if (!isRecord(raw)) return
    const error = raw['error']
    if (error !== undefined && error !== null) {
        throw CloudBaseSdkError.from(error)
    }
    // V4 文档库将集合缺失等业务码放在 data.code；成功查询的 data 为数组或含 list
    const data = raw['data']
    const source = isRecord(data) && !('list' in data) ? data : raw
    const code = source['code']
    if (typeof code !== 'string' || code.trim().length === 0) return
    const message = typeof source['message'] === 'string' && source['message'].length > 0
        ? source['message']
        : `数据库操作失败：${code}`
    const requestId = raw['requestId']
    throw CloudBaseSdkError.from({
        code,
        message,
        ...(typeof requestId === 'string' ? { requestId } : {}),
    })
}

/**
 * 执行只读方法（get / count），网络与限流类错误可安全重试。
 * @param chain 查询、集合或文档的链式对象
 * @param method 方法名
 */
export async function executeRead(chain: Chain, method: 'get' | 'count'): Promise<unknown> {
    return withRetry(async () => {
        const raw = await call(chain, method)
        assertNoFailureCode(raw)
        return raw
    })
}

/**
 * 执行写入方法（update / remove / set），不重试。
 * @param chain 查询、集合或文档的链式对象
 * @param method 方法名
 * @param args 方法参数
 */
export async function executeWrite(chain: Chain, method: string, ...args: unknown[]): Promise<unknown> {
    const raw = await call(chain, method, ...args)
    assertNoFailureCode(raw)
    return raw
}

/** 执行聚合 end：读操作，可安全重试 */
export async function executeAggregateEnd(chain: Chain): Promise<unknown> {
    return withRetry(async () => {
        const raw = await call(chain, 'end')
        assertNoFailureCode(raw)
        return raw
    })
}

/** 归一聚合结果：可选 requestId 仅在底层提供时出现 */
export function toAggregateResult<T extends Record<string, unknown>>(raw: unknown): AggregateResult<T> {
    const requestId = readString(raw, 'requestId')
    return {
        data: readDataArray(raw).map((row) => row as T),
        ...(requestId === undefined ? {} : { requestId }),
    }
}

/** 读取可选的 requestId */
function optionalRequestId(raw: unknown): { requestId?: string } {
    const requestId = readString(raw, 'requestId')
    return requestId === undefined ? {} : { requestId }
}

/** 归一查询结果：保留官方 total 与 requestId */
export function toGetResult(raw: unknown): GetResult {
    return {
        data: readDataArray(raw),
        ...optionalRequestId(raw),
        ...(() => {
            const total = readNumber(raw, 'total')
            return total === undefined ? {} : { total }
        })(),
    }
}

/** 归一计数结果 */
export function toCountResult(raw: unknown): CountResult {
    return { total: readNumber(raw, 'total') ?? 0, ...optionalRequestId(raw) }
}

/** 归一更新结果 */
export function toUpdateResult(raw: unknown): UpdateResult {
    const upsertedId = readString(raw, 'upsertedId')
    return {
        updated: readNumber(raw, 'updated') ?? 0,
        ...(upsertedId === undefined ? {} : { upsertedId }),
        ...optionalRequestId(raw),
    }
}

/** 归一删除结果 */
export function toRemoveResult(raw: unknown): RemoveResult {
    return { deleted: readNumber(raw, 'deleted') ?? 0, ...optionalRequestId(raw) }
}

/** 归一覆盖写入结果：created/upsertedId/requestId 仅在底层提供时出现 */
export function toSetResult(raw: unknown): SetResult {
    const created = readNumber(raw, 'created')
    const upsertedId = readString(raw, 'upsertedId')
    return {
        updated: readNumber(raw, 'updated') ?? 0,
        ...(created === undefined ? {} : { created }),
        ...(upsertedId === undefined ? {} : { upsertedId }),
        ...optionalRequestId(raw),
    }
}
