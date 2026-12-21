/**
 * PostgREST 风格客户端入口：from(table) 提供表级 CRUD，rpc() 调用数据库函数。
 * 复用约定：入口只做操作分派与选项注入，SQL 生成与响应归一全部委托 PgPostgrestBuilder；
 * from 返回的门面对象与官方文档 db.from(table) 链式调用形态一致，关系配置由构造时注入。
 * 关键约束：表名经构建器的 escapeIdentifier 校验；写入值与过滤值一律参数化；
 * 返回 PgPostgrestQuery（thenable），await 时产出 { data, error }，不在此层吞掉异常。
 */

import { PgPostgrestBuilder } from './builder'
import { createRelationLoader } from './select'
import type { PgPostgrestExecutor, PgPostgrestQuery, PgSelectOptions, PgMutationOptions, PgUpsertOptions, PgRpcOptions } from './types'
import type { PgPostgrestRelationMap } from './select'
import type { PgRelationLoader } from './select'

/** 表级构建器门面：对齐官方文档 db.from(table) 后的 CRUD 方法 */
export interface PgPostgrestTable {
    select<T>(columns?: string, options?: PgSelectOptions): PgPostgrestQuery<T>
    insert<T>(values: Record<string, unknown> | readonly Record<string, unknown>[], options?: PgMutationOptions): PgPostgrestQuery<T>
    update<T>(values: Record<string, unknown>, options?: PgMutationOptions): PgPostgrestQuery<T>
    upsert<T>(values: Record<string, unknown> | readonly Record<string, unknown>[], options?: PgUpsertOptions): PgPostgrestQuery<T>
    delete<T>(options?: PgMutationOptions): PgPostgrestQuery<T>
}

/** 创建表级构建器门面 */
function createTable(
    executor: PgPostgrestExecutor,
    table: string,
    relations: PgPostgrestRelationMap | undefined,
    loader: PgRelationLoader,
): PgPostgrestTable {
    return {
        select<T>(columns?: string, options?: PgSelectOptions): PgPostgrestQuery<T> {
            return PgPostgrestBuilder
                .create<T>(executor, 'select', table, relations, loader)
                .withColumns(columns)
                .withCount(options?.count, options?.head === true)
        },
        insert<T>(values: Record<string, unknown> | readonly Record<string, unknown>[], options?: PgMutationOptions): PgPostgrestQuery<T> {
            return PgPostgrestBuilder
                .create<T>(executor, 'insert', table, relations, loader)
                .withValues(values)
                .withCount(options?.count)
        },
        update<T>(values: Record<string, unknown>, options?: PgMutationOptions): PgPostgrestQuery<T> {
            return PgPostgrestBuilder
                .create<T>(executor, 'update', table, relations, loader)
                .withValues(values)
                .withCount(options?.count)
        },
        upsert<T>(values: Record<string, unknown> | readonly Record<string, unknown>[], options?: PgUpsertOptions): PgPostgrestQuery<T> {
            return PgPostgrestBuilder
                .create<T>(executor, 'upsert', table, relations, loader)
                .withValues(values)
                .withCount(options?.count)
                .withUpsert(options?.onConflict, options?.ignoreDuplicates === true)
        },
        delete<T>(options?: PgMutationOptions): PgPostgrestQuery<T> {
            return PgPostgrestBuilder
                .create<T>(executor, 'delete', table, relations, loader)
                .withCount(options?.count)
        },
    }
}

/**
 * PostgREST 风格客户端：以直连 SQL 复刻官方 db.from()/db.rpc() 的调用形态。
 */
export class PgPostgrest {
    private readonly executor: PgPostgrestExecutor
    private readonly relations: PgPostgrestRelationMap | undefined
    private readonly relationLoader: PgRelationLoader

    constructor(executor: PgPostgrestExecutor, relations?: PgPostgrestRelationMap) {
        this.executor = executor
        this.relations = relations
        this.relationLoader = createRelationLoader(executor)
    }

    /** 取得表级 CRUD 门面 */
    from(table: string): PgPostgrestTable {
        return createTable(this.executor, table, this.relations, this.relationLoader)
    }

    /** 调用数据库函数：返回可链式过滤/排序的查询 */
    rpc<T>(functionName: string, params?: Record<string, unknown>, options?: PgRpcOptions): PgPostgrestQuery<T> {
        return PgPostgrestBuilder
            .create<T>(this.executor, 'rpc', functionName, this.relations, this.relationLoader)
            .withRpc(params, options)
            .withCount(options?.count === undefined ? undefined : 'exact', options?.head === true)
    }
}
