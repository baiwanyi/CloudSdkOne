/**
 * PostgreSQL PostgREST 风格查询模块出口：直连 SQL 复刻官方 db.from()/db.rpc() 能力。
 * 复用约定：执行器可传 PgSdk 或事务上下文，关系配置可选注入以启用嵌入关联查询；
 * 响应与过滤器/修饰符类型统一从本 barrel 转出，消费端按官方文档链式调用。
 * 关键约束：本模块仅聚合导出，不触发连接池建连；所有 SQL 在执行器层参数化执行。
 */
export { PgPostgrest } from './client'
export type { PgPostgrestTable } from './client'
export { PgPostgrestBuilder } from './builder'
export { createFilterContext, compileFilters, resolveOperator } from './filters'
export type { PgFilterContextImpl, PgFilterChunk } from './filters'
export { parseSelect, compileSelect, collectEmbedTables, createRelationLoader, resolveRelation } from './select'
export type { PgEmbedModifier, PgEmbedOrder, PgPostgrestRelation, PgPostgrestRelationMap, PgRelationLoader, PgSelectNode, PgSelectField, PgSelectProjection } from './select'
export type {
    PgPostgrestError,
    PgPostgrestResponse,
    PgPostgrestExecutor,
    PgPostgrestCountMode,
    PgSelectOptions,
    PgMutationOptions,
    PgUpsertOptions,
    PgRpcOptions,
    PgOrderOptions,
    PgOverrideTypesOptions,
    PgReferencedOptions,
    PgTextSearchOptions,
    PgFilterSpec,
    PgOrderSpec,
    PgSimpleFilterOperator,
    PgPostgrestThenable,
    PgPostgrestQuery,
} from './types'
