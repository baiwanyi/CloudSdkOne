/**
 * 集合引用：封装文档级 CRUD、集合级查询与批量新增。
 * 复用约定：所有参数校验走 guard，写入经 operations；批量新增分批并发以控制限流。
 * 关键约束：addAll 非原子，部分失败时抛 DB_ADD_ALL_PARTIAL 并给出已成功条数。
 */
import { AggregatePipeline } from './aggregate-pipeline'
import { call, toChain } from './chain'
import { DocumentHandle } from './document-handle'
import { validateDocId, validateFilter, validateWriteData } from './guard'
import { executeRead, toCountResult, toGetResult } from './operations'
import { QueryBuilder } from './query-builder'
import type { AddResult, CountResult, DocumentId, GetResult, QueryCondition } from '../../types'
import type { Chain } from './chain'
import { CloudBaseSdkError, isRecord, readString } from '../../core'

/** 批量新增的单批并发上限：兼顾吞吐与连接池/限流压力 */
const ADD_ALL_BATCH_SIZE = 20

/** 归一化 add 结果：批量取 ids/insertedIds，单条取 id/_id，保留 requestId */
function toAddResult(raw: unknown, isBatch: boolean): AddResult {
    const requestId = readString(raw, 'requestId')
    const requestIdField = requestId === undefined ? {} : { requestId }
    if (isBatch) {
        const ids: string[] = []
        if (isRecord(raw)) {
            const source = Array.isArray(raw['ids'])
                ? raw['ids']
                : Array.isArray(raw['insertedIds']) ? raw['insertedIds'] : []
            for (const item of source) {
                if (typeof item === 'string') ids.push(item)
            }
        }
        return { ids, ...requestIdField }
    }
    const id = readString(raw, '_id') ?? readString(raw, 'id')
    return { ...(id === undefined ? {} : { id }), ...requestIdField }
}

export class CollectionHandle {
    private readonly chain: Chain

    constructor(chain: Chain) {
        this.chain = chain
    }

    /** 底层集合对象 */
    get raw(): Chain {
        return this.chain
    }

    /** 取文档引用：官方支持 string | number 类型的文档 ID */
    doc(id: DocumentId): DocumentHandle {
        validateDocId(id)
        return new DocumentHandle(toChain(call(this.chain, 'doc', id), 'doc'))
    }

    /**
     * 新增文档：对齐官方 add(data: object | object[])，单次调用支持单条与批量。
     * 允许 _id 用于幂等占位，禁止 _openid。
     */
    async add(data: Record<string, unknown> | Array<Record<string, unknown>>): Promise<AddResult> {
        const isBatch = Array.isArray(data)
        const docs = isBatch ? data : [data]
        for (const doc of docs) validateWriteData(doc, { allowId: true })
        const raw: unknown = await call(this.chain, 'add', data)
        return toAddResult(raw, isBatch)
    }

    /**
     * 批量新增：分批并发调用官方批量 add（每批 20 条，单次请求即批量）。
     * 非原子，部分失败时抛 DB_ADD_ALL_PARTIAL 并给出已成功条数。
     */
    async addAll(docs: Array<Record<string, unknown>>): Promise<AddResult> {
        if (docs.length === 0) return { ids: [] }
        for (const doc of docs) validateWriteData(doc, { allowId: true })
        const ids: string[] = []
        for (let index = 0; index < docs.length; index += ADD_ALL_BATCH_SIZE) {
            const batch = docs.slice(index, index + ADD_ALL_BATCH_SIZE)
            const results = await Promise.allSettled(batch.map((doc) => this.add(doc)))
            const failedIndexes: number[] = []
            let firstError: unknown
            results.forEach((result, offset) => {
                if (result.status === 'fulfilled') {
                    if (result.value.id !== undefined) ids.push(result.value.id)
                    else if (result.value.ids) ids.push(...result.value.ids)
                    return
                }
                failedIndexes.push(index + offset)
                if (firstError === undefined) firstError = result.reason
            })
            if (failedIndexes.length > 0) {
                throw new CloudBaseSdkError(
                    'DB_ADD_ALL_PARTIAL', 'database',
                    `批量新增部分失败 ${String(failedIndexes.length)} 条（首条下标 ${String(failedIndexes[0] ?? 0)}），已成功 ${String(ids.length)} 条`,
                    { cause: firstError },
                )
            }
        }
        return { ids }
    }

    /** 创建查询 */
    where(condition: QueryCondition = {}): QueryBuilder {
        validateFilter(condition)
        return new QueryBuilder(toChain(call(this.chain, 'where', condition), 'where'))
    }

    /** 查询全部 */
    async get(): Promise<GetResult> {
        return toGetResult(await executeRead(this.chain, 'get'))
    }

    /** 统计集合文档数 */
    async count(): Promise<CountResult> {
        return toCountResult(await executeRead(this.chain, 'count'))
    }

    /** 获取聚合管道 */
    aggregate(): AggregatePipeline {
        return new AggregatePipeline(toChain(call(this.chain, 'aggregate'), 'aggregate'))
    }
}
