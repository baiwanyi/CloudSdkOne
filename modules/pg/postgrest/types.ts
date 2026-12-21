/**
 * PostgREST 风格查询的公共契约：响应包络、执行器端口、CRUD 选项与构建器接口。
 * 复用约定：对齐官方文档 `db.from(table)` / `db.rpc()` 链式调用，统一返回 { data, error }；
 * 执行器端口复用 PgSdk 的 query 方法，过滤器与修饰符以不可变状态累积后统一生成参数化 SQL。
 * 关键约束：所有值经 $n 占位符传递，列名/表名经白名单转义；limit/offset 等数值型选项强制校验，
 * 避免拼接进 SQL；构建器为 thenable，可被 await 直接触发执行。
 */

import type { PgQueryParams, PgQueryResult, PgRow } from '../types'

/** PostgREST 风格错误负载：对齐官方 { message, details, hint, code } */
export interface PgPostgrestError {
    readonly message: string
    readonly details?: string | null
    readonly hint?: string | null
    readonly code?: string | null
}

/** 统一响应包络：data 与 error 互斥，head/count 场景返回 count */
export interface PgPostgrestResponse<T> {
    readonly data: T | null
    readonly error: PgPostgrestError | null
    readonly count?: number | null
}

/** 执行器端口：PgSdk.query 与事务上下文结构兼容 */
export interface PgPostgrestExecutor {
    query<T extends PgRow = PgRow>(text: string, params?: PgQueryParams): Promise<PgQueryResult<T>>
}

/** 计数算法：与官方文档一致 */
export type PgPostgrestCountMode = 'exact' | 'planned' | 'estimated'

/** select 选项：count 计数算法与 head 仅计数开关 */
export interface PgSelectOptions {
    readonly count?: 'exact'
    readonly head?: boolean
}

/** insert/update/delete 通用选项 */
export interface PgMutationOptions {
    readonly count?: 'exact'
}

/** upsert 选项：忽略重复、指定冲突列 */
export interface PgUpsertOptions extends PgMutationOptions {
    readonly ignoreDuplicates?: boolean
    readonly onConflict?: string
}

/** rpc 选项：计数、仅计数、GET 调用 */
export interface PgRpcOptions {
    readonly count?: PgPostgrestCountMode
    readonly head?: boolean
    readonly get?: boolean
}

/** order 命名参数：升序、空值位置、引用表 */
export interface PgOrderOptions {
    readonly ascending?: boolean
    readonly nullsFirst?: boolean
    readonly referencedTable?: string
}

/** limit/range 命名参数：引用表 */
export interface PgReferencedOptions {
    readonly referencedTable?: string
}

/** textSearch 命名参数：文本搜索配置、类型与可选的预计算 tsvector 列 */
export interface PgTextSearchOptions {
    readonly config?: string
    readonly type?: 'plain' | 'phrase' | 'websearch'
    /** 已建 GIN 索引的 tsvector 列名；指定后直接以该列匹配，避免对普通文本列即时向量化 */
    readonly tsvectorColumn?: string
}

/** 过滤器描述：判别联合，区分简单过滤、取反、逃生舱口与 OR 组合 */
export type PgFilterSpec =
    | {
        readonly kind: 'simple'
        readonly column: string
        readonly operator: PgSimpleFilterOperator
        readonly value: unknown
        readonly options?: PgTextSearchOptions
    }
    | {
        readonly kind: 'not' | 'filter'
        readonly column: string
        readonly operator: string
        readonly value: unknown
    }
    | {
        readonly kind: 'or'
        readonly filters: string
        readonly referencedTable?: string
    }

/** 排序描述：列与选项 */
export interface PgOrderSpec {
    readonly column: string
    readonly options?: PgOrderOptions
}

/** 简单过滤操作符：可直接编译为单一 SQL 表达式 */
export type PgSimpleFilterOperator =
    | 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte'
    | 'like' | 'ilike' | 'is' | 'in'
    | 'contains' | 'containedBy' | 'overlaps'
    | 'textSearch'
    | 'rangeGt' | 'rangeGte' | 'rangeLt' | 'rangeLte' | 'rangeAdjacent'
    | 'match'

/** overrideTypes 选项：merge=false 时完全替换类型 */
export interface PgOverrideTypesOptions {
    readonly merge?: boolean
}

/** 可等待的查询接口：await 时执行并归一化 { data, error } */
export interface PgPostgrestThenable<T> extends PromiseLike<PgPostgrestResponse<T>> {
    /** 单条返回：零行或多行时报错 */
    single(): PgPostgrestQuery<T>
    /** 至多单条返回：零行或一行 */
    maybeSingle(): PgPostgrestQuery<T>
}

/** 带过滤器与修饰符的查询接口：所有方法返回自身以支持链式调用 */
export interface PgPostgrestQuery<T> extends PgPostgrestThenable<T> {
    /** 写操作链式返回投影列；读操作等价于列选择 */
    select(columns?: string): PgPostgrestQuery<T>
    eq(column: string, value: unknown): PgPostgrestQuery<T>
    neq(column: string, value: unknown): PgPostgrestQuery<T>
    gt(column: string, value: unknown): PgPostgrestQuery<T>
    gte(column: string, value: unknown): PgPostgrestQuery<T>
    lt(column: string, value: unknown): PgPostgrestQuery<T>
    lte(column: string, value: unknown): PgPostgrestQuery<T>
    like(column: string, pattern: string): PgPostgrestQuery<T>
    ilike(column: string, pattern: string): PgPostgrestQuery<T>
    is(column: string, value: unknown): PgPostgrestQuery<T>
    in(column: string, values: readonly unknown[]): PgPostgrestQuery<T>
    contains(column: string, value: readonly unknown[] | Record<string, unknown>): PgPostgrestQuery<T>
    containedBy(column: string, value: readonly unknown[] | Record<string, unknown>): PgPostgrestQuery<T>
    overlaps(column: string, value: readonly unknown[] | string): PgPostgrestQuery<T>
    textSearch(column: string, query: string, options?: PgTextSearchOptions): PgPostgrestQuery<T>
    rangeGt(column: string, range: string): PgPostgrestQuery<T>
    rangeGte(column: string, range: string): PgPostgrestQuery<T>
    rangeLt(column: string, range: string): PgPostgrestQuery<T>
    rangeLte(column: string, range: string): PgPostgrestQuery<T>
    rangeAdjacent(column: string, range: string): PgPostgrestQuery<T>
    match(query: Record<string, unknown>): PgPostgrestQuery<T>
    not(column: string, operator: string, value: unknown): PgPostgrestQuery<T>
    or(filters: string, options?: PgReferencedOptions): PgPostgrestQuery<T>
    filter(column: string, operator: string, value: unknown): PgPostgrestQuery<T>
    order(column: string, options?: PgOrderOptions): PgPostgrestQuery<T>
    limit(count: number, options?: PgReferencedOptions): PgPostgrestQuery<T>
    range(from: number, to: number, options?: PgReferencedOptions): PgPostgrestQuery<T>
    abortSignal(signal: AbortSignal): PgPostgrestQuery<T>
    overrideTypes<TNext, _Options extends PgOverrideTypesOptions = PgOverrideTypesOptions>(): PgPostgrestQuery<TNext>
}
