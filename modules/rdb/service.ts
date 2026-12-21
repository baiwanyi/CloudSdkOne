/**
 * 关系型数据库门面：收口官方 app.rdb() 的 PostgREST 表级查询构建器入口。
 * 复用约定：from(table) 返回官方查询构建器，select/insert/upsert/update/delete 及全部过滤器、
 * 修饰符（eq/neq/gt/in/like/is/order/limit/range/single 等）沿用官方 API，不重复实现。
 * 关键约束：本门面只做实例取得与类型收窄，返回官方 { data, error } 契约；权限由 RLS 与调用身份裁决。
 */
import type { CloudBaseApp } from '../../core'
import type { SdkApp } from '../../core'

/** 官方 rdb 客户端（app.rdb() 返回值） */
export type RdbClient = ReturnType<SdkApp['rdb']>
/** 官方表名类型（from 的第一个参数） */
export type RdbTableName = Parameters<RdbClient['from']>[0]
/** 官方表级查询构建器（from(table) 返回值） */
export type TableQueryBuilder = ReturnType<RdbClient['from']>

/**
 * 关系型数据库服务门面。
 * from() 返回官方查询构建器，消费端按 PostgREST 官方文档链式调用 select/insert/upsert/update/delete
 * 与过滤器/修饰符，服务不干预其语义。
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
}
