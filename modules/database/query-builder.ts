/**
 * 查询构建器：封装 where/orderBy/limit/skip/field 链式调用与读写执行。
 * 复用约定：参数校验统一走 guard，读写经 operations 归一；聚合阶段经独立 AggregatePipeline 构造。
 * 关键约束：写操作不自动重试；官方已废弃的 watch() 不在本门面提供。
 */
import { AggregatePipeline } from './aggregate-pipeline'
import { call, toChain } from './chain'
import { sanitizeLimit, sanitizeSkip, validateFilter, validateOrderBy, validateProjection, validateWriteData } from './guard'
import { executeRead, executeWrite, toCountResult, toGetResult, toRemoveResult, toUpdateResult } from './operations'
import type {
    CountResult,
    GetResult,
    OrderByDirection,
    QueryCondition,
    RemoveResult,
    UpdateResult,
} from '../../types'
import type { Chain } from './chain'

export class QueryBuilder {
    private readonly chain: Chain

    constructor(chain: Chain) {
        this.chain = chain
    }

    /** 底层查询对象，用于官方新增能力的扩展调用 */
    get raw(): Chain {
        return this.chain
    }

    /** 追加过滤条件 */
    where(condition: QueryCondition): QueryBuilder {
        validateFilter(condition)
        return new QueryBuilder(toChain(call(this.chain, 'where', condition), 'where'))
    }

    /** 指定排序字段与方向 */
    orderBy(field: string, direction: OrderByDirection = 'asc'): QueryBuilder {
        validateOrderBy(field)
        return new QueryBuilder(toChain(call(this.chain, 'orderBy', field, direction), 'orderBy'))
    }

    /** 限制返回条数（上限 1000，非正值抛错） */
    limit(value: number): QueryBuilder {
        return new QueryBuilder(toChain(call(this.chain, 'limit', sanitizeLimit(value)), 'limit'))
    }

    /** 跳过指定条数（非负，官方未设上限） */
    skip(value: number): QueryBuilder {
        return new QueryBuilder(toChain(call(this.chain, 'skip', sanitizeSkip(value)), 'skip'))
    }

    /** 指定返回字段 */
    field(fields: Record<string, boolean | 0 | 1>): QueryBuilder {
        validateProjection(fields)
        return new QueryBuilder(toChain(call(this.chain, 'field', fields), 'field'))
    }

    /** 执行查询 */
    async get(): Promise<GetResult> {
        return toGetResult(await executeRead(this.chain, 'get'))
    }

    /** 条件更新：返回受影响条数（不重试） */
    async update(data: Record<string, unknown>): Promise<UpdateResult> {
        validateWriteData(data)
        return toUpdateResult(await executeWrite(this.chain, 'update', data))
    }

    /** 条件删除：返回删除条数（不重试） */
    async remove(): Promise<RemoveResult> {
        return toRemoveResult(await executeWrite(this.chain, 'remove'))
    }

    /** 统计匹配文档数 */
    async count(): Promise<CountResult> {
        return toCountResult(await executeRead(this.chain, 'count'))
    }

    /** 获取聚合管道 */
    aggregate(): AggregatePipeline {
        return new AggregatePipeline(toChain(call(this.chain, 'aggregate'), 'aggregate'))
    }
}
