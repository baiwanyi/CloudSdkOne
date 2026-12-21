/**
 * 集合引用：封装文档级 CRUD、集合级查询与批量新增。
 * 复用约定：所有参数校验走 guard，写入经 operations；批量新增按批单次请求、批间有界并发。
 * 关键约束：每批 20 条走官方一次批量 add，批间并发上限受控；addAll 非原子，部分失败抛 DB_ADD_ALL_PARTIAL。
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

/** 批量新增的单批条数：每批走官方一次批量 add 请求 */
const ADD_ALL_BATCH_SIZE = 20

/** 批量新增的批间并发上限：兼顾吞吐与访问层限流压力 */
const ADD_ALL_CONCURRENCY = 4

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
     * 批量新增：每批 20 条走官方一次批量 add，批间有界并发（上限 4）。
     * 非原子，部分失败时抛 DB_ADD_ALL_PARTIAL 并给出已成功条数。
     */
    async addAll(docs: Array<Record<string, unknown>>): Promise<AddResult> {
        if (docs.length === 0) return { ids: [] }
        for (const doc of docs) validateWriteData(doc, { allowId: true })
        const batches: Array<Array<Record<string, unknown>>> = []
        for (let index = 0; index < docs.length; index += ADD_ALL_BATCH_SIZE) {
            batches.push(docs.slice(index, index + ADD_ALL_BATCH_SIZE))
        }
        const ids: string[] = []
        let firstError: unknown
        let failedCount = 0
        // 按批切片后以固定并发窗口推进，每窗内并行、窗间等待，避免一次发出全部请求
        for (let start = 0; start < batches.length; start += ADD_ALL_CONCURRENCY) {
            const window = batches.slice(start, start + ADD_ALL_CONCURRENCY)
            const results = await Promise.allSettled(window.map((batch) => this.add(batch)))
            results.forEach((result) => {
                if (result.status === 'fulfilled') {
                    if (result.value.ids) ids.push(...result.value.ids)
                    else if (result.value.id !== undefined) ids.push(result.value.id)
                    return
                }
                failedCount += 1
                if (firstError === undefined) firstError = result.reason
            })
        }
        if (failedCount > 0) {
            throw new CloudBaseSdkError(
                'DB_ADD_ALL_PARTIAL', 'database',
                `批量新增部分失败 ${String(failedCount)} 批，已成功 ${String(ids.length)} 条`,
                { cause: firstError },
            )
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
