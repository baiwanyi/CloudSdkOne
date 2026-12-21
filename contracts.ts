/**
 * 云函数治理能力共享的存储契约：幂等、熔断、配额、失败锁定、任务锁与小程序令牌。
 * 复用约定：接口只描述调用方注入的条件原语，由 SDK 的 PG Store 适配器实现；
 * 消费方 cloudfunctionone 的 packages/* 从本文件重导出，保持单一定义源。
 * 关键约束：条件更新与条件自增必须由存储层单条原子操作完成，禁止先读后写；
 * 主键派生须规范化为平台允许的字符集，不得把冒号等分隔符直接拼进文档 ID。
 */

/** 失败锁定存储适配器：由调用方注入，使锁定状态跨实例共享 */
export interface LockoutStore {
    readonly get: (id: string) => Promise<Record<string, unknown> | null>
    readonly insert: (id: string, value: Record<string, unknown>) => Promise<boolean>
    /** 条件自增：仅当 field < limit 时自增，返回 1 表示自增成功 */
    readonly incWhereLessThan: (id: string, field: string, delta: number, limit: number) => Promise<number>
    /** 条件更新：仅当 field < value 时写入 patch */
    readonly updateWhereLt: (id: string, field: string, value: number, patch: Record<string, unknown>) => Promise<number>
    readonly update: (id: string, patch: Record<string, unknown>) => Promise<number>
    readonly remove: (id: string) => Promise<number>
}

/** 时间片认领存储适配器：由调用方注入，方法语义与 PG 键值 Store 对齐 */
export interface TaskLockStore {
    /** 记录不存在或已过期时创建并返回 true，记录中保存 owner 供条件释放 */
    readonly tryAcquire: (id: string, owner: string, expiresAt: number) => Promise<boolean>
    /** 条件删除：仅当记录仍属于 owner 时删除，返回是否删除成功 */
    readonly release: (id: string, owner: string) => Promise<boolean>
}

/** 熔断存储适配器 */
export interface CircuitStore {
    readonly get: (id: string) => Promise<Record<string, unknown> | null>
    readonly set: (id: string, value: Record<string, unknown>) => Promise<void>
    /** 不存在则创建并返回 true，已存在返回 false（首次失败并发建初值时用） */
    readonly insert: (id: string, value: Record<string, unknown>) => Promise<boolean>
    readonly updateWhere: (id: string, condition: Record<string, unknown>, value: Record<string, unknown>) => Promise<number>
    readonly remove: (id: string) => Promise<number>
}

/** 幂等存储适配器：由业务注入 */
export interface IdempotencyStore {
    readonly get: (id: string) => Promise<Record<string, unknown> | null>
    readonly insert: (id: string, value: Record<string, unknown>) => Promise<boolean>
    readonly set: (id: string, value: Record<string, unknown>) => Promise<void>
    /** 条件写入：仅当记录仍满足 condition 时写入，返回是否命中（pending 超时接管用） */
    readonly replaceWhere: (id: string, condition: Record<string, unknown>, value: Record<string, unknown>) => Promise<boolean>
}

/** 配额存储适配器：由业务注入 */
export interface QuotaStore {
    readonly get: (id: string) => Promise<Record<string, unknown> | null>
    readonly insert: (id: string, value: Record<string, unknown>) => Promise<boolean>
    readonly inc: (id: string, field: string, delta: number, initial: Record<string, unknown>) => Promise<void>
    readonly incWhereLessThan: (
        id: string,
        field: string,
        delta: number,
        limit: number,
    ) => Promise<number>
    /** 条件自减：仅当文档存在且 field > 0 时减 1，返回 1 表示成功；不创建文档 */
    readonly decIfExists: (id: string, field: string) => Promise<number>
    readonly remove: (id: string) => Promise<number>
}

/** 令牌存储适配器：与中间件 Store 条件原语同口径，由调用方注入具体实现 */
export interface AccessTokenStore {
    readonly get: (id: string) => Promise<Record<string, unknown> | null>
    readonly insert: (id: string, value: Record<string, unknown>) => Promise<boolean>
    readonly updateWhereLt: (id: string, field: string, value: number, patch: Record<string, unknown>) => Promise<number>
    readonly update: (id: string, patch: Record<string, unknown>) => Promise<number>
}
