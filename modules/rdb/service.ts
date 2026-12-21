/**
 * 关系型数据库门面：收口官方 app.rdb() 的 PostgREST 表级查询构建器与 RPC 入口。
 * 复用约定：from(table) 返回官方查询构建器，select/insert/upsert/update/delete 及全部过滤器、
 * 修饰符（eq/neq/gt/in/like/is/order/limit/range/single 等）沿用官方 API，不重复实现；
 * rpc() 返回官方可等待查询对象，链式过滤与修饰符按官方文档使用。
 * 关键约束：本地 SDK 类型未声明 rdb().rpc()，本门面经运行时守卫后返回官方查询对象；
 * 本门面只做实例取得与类型收窄，返回官方 { data, error } 契约；权限由 RLS 与调用身份裁决。
 */
import { CloudBaseSdkError, isFunction, isRecord } from '../../core'
import type { CloudBaseApp } from '../../core'
import type { SdkApp } from '../../core'

/** 官方 rdb 客户端（app.rdb() 返回值） */
export type RdbClient = ReturnType<SdkApp['rdb']>
/** 官方表名类型（from 的第一个参数） */
export type RdbTableName = Parameters<RdbClient['from']>[0]
/** 官方表级查询构建器（from(table) 返回值） */
export type TableQueryBuilder = ReturnType<RdbClient['from']>

/** RPC 选项：对齐官方 rpc(functionName, params, options) */
export interface RdbRpcOptions {
    readonly head?: boolean
    readonly get?: boolean
    readonly count?: 'exact' | 'planned' | 'estimated'
}

/** RPC 错误负载：对齐 PostgREST 错误结构 */
export interface RdbRpcError {
    readonly message: string
    readonly code?: string
    readonly details?: string | null
    readonly hint?: string | null
}

/** RPC 响应包络：对齐官方 { data, error, count? } */
export interface RdbRpcResponse<T> {
    readonly data: T | null
    readonly error: RdbRpcError | null
    readonly count?: number | null
}

/** RPC 查询对象：官方返回的可等待构建器（常用链式子集） */
export interface RdbRpcQuery<T> extends PromiseLike<RdbRpcResponse<T>> {
    select(columns?: string): RdbRpcQuery<T>
    eq(column: string, value: unknown): RdbRpcQuery<T>
    order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): RdbRpcQuery<T>
    limit(count: number): RdbRpcQuery<T>
    single(): RdbRpcQuery<T>
    maybeSingle(): RdbRpcQuery<T>
}

const RPC_QUERY_METHODS = ['select', 'eq', 'order', 'limit', 'single', 'maybeSingle'] as const

/** 收窄官方 rdb().rpc() 返回值为可等待且支持常用链式方法的查询对象 */
function isRdbRpcQuery<T>(value: unknown): value is RdbRpcQuery<T> {
    if (!isRecord(value) || !isFunction(value['then'])) return false
    return RPC_QUERY_METHODS.every((name) => isFunction(value[name]))
}

/**
 * 关系型数据库服务门面。
 * from() 返回官方查询构建器，消费端按 PostgREST 官方文档链式调用 select/insert/upsert/update/delete
 * 与过滤器/修饰符；rpc() 调用数据库函数并返回官方可等待查询对象，服务不干预其语义。
 */
export class RdbService {
    private readonly app: CloudBaseApp

    constructor(app: CloudBaseApp) {
        this.app = app
    }

    /** 取得底层官方 rdb 客户端 */
    get client(): RdbClient {
        return this.app.raw.rdb()
    }

    /** 取得表/视图查询构建器（返回类型由官方 from 重载推导） */
    from(table: RdbTableName) {
        return this.client.from(table)
    }

    /** 调用 PostgreSQL 数据库函数：返回官方可等待查询对象，支持链式过滤与修饰符 */
    rpc<TReturn = unknown>(
        functionName: string,
        params?: Record<string, unknown>,
        options?: RdbRpcOptions,
    ): RdbRpcQuery<TReturn> {
        const client: unknown = this.client
        if (!isRecord(client)) {
            throw new CloudBaseSdkError('RDB_RPC_UNAVAILABLE', 'database', 'rdb 客户端不可用，无法调用 rpc')
        }
        const rpc: unknown = Reflect.get(client, 'rpc')
        if (!isFunction(rpc)) {
            throw new CloudBaseSdkError('RDB_RPC_UNAVAILABLE', 'database', '当前 SDK 不支持 app.rdb().rpc()')
        }
        const query: unknown = Reflect.apply(rpc, client, [functionName, params, options])
        if (!isRdbRpcQuery<TReturn>(query)) {
            throw new CloudBaseSdkError('RDB_RPC_RESPONSE_INVALID', 'database', 'rdb().rpc() 未返回有效的可等待查询对象')
        }
        return query
    }
}
