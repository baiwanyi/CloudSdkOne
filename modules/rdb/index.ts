/**
 * 关系型数据库模块统一出口：门面服务与官方 PostgREST 类型转出。
 * 复用约定：消费端通过 RdbService.from() 取得官方查询构建器，链式调用与返回结构沿用官方定义。
 * 关键约束：本 barrel 仅聚合导出，不触发 rdb 初始化。
 */
export { RdbService } from './service'
export type { RdbClient, RdbTableName, TableQueryBuilder } from './service'
