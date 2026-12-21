/**
 * 事务上下文：仅暴露集合入口，底层事务对象不在回调外泄露。
 * 复用约定：集合名校验走 guard，集合句柄从 collection-handle 构造。
 * 关键约束：回调结束后 invalidate()，禁止跨生命周期使用。
 */
import { call, toChain } from './chain'
import { CollectionHandle } from './collection-handle'
import { validateCollectionName } from './guard'
import type { Chain } from './chain'
import { CloudBaseSdkError } from '../../core'

export class TransactionScope {
    private readonly tx: Chain
    private isActive = true

    constructor(tx: Chain) {
        this.tx = tx
    }

    /** 事务回调结束后由门面调用，禁止跨生命周期使用 */
    invalidate(): void {
        this.isActive = false
    }

    /** 取事务内集合引用 */
    collection(name: string): CollectionHandle {
        this.assertActive()
        validateCollectionName(name)
        return new CollectionHandle(toChain(call(this.tx, 'collection', name), 'collection'))
    }

    /** 显式提交事务（不调用时由 SDK 在回调结束后自动提交） */
    async commit(): Promise<void> {
        this.assertActive()
        await Promise.resolve(call(this.tx, 'commit'))
    }

    /** 显式回滚事务 */
    async rollback(reason?: unknown): Promise<void> {
        this.assertActive()
        await Promise.resolve(call(this.tx, 'rollback', reason))
    }

    /** 校验上下文仍在回调生命周期内 */
    private assertActive(): void {
        if (!this.isActive) {
            throw new CloudBaseSdkError('DB_TRANSACTION_INVALID', 'database', '事务上下文已失效，禁止在回调外使用')
        }
    }
}
