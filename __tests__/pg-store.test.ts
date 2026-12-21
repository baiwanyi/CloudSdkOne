/**
 * PostgreSQL KV Store 与适配器测试：验证参数化、CAS 语义、过期判定与错误类型收口。
 * 复用约定：桩执行器捕获 SQL 与参数并返回可配置行数，不发起真实数据库连接。
 * 关键约束：条件更新以 RETURNING 行数为准；限流窗口键包含时间片；校验异常统一为 PgSdkError。
 */
import { describe, expect, it, vi } from 'vitest'
import {
    PgSdkError, createPgCircuitStore, createPgIdempotencyStore, createPgKvStore,
    createPgQuotaStore, createPgWindowLimiter,
} from '../modules/pg'
import type { PgRow, PgStoreExecutor } from '../modules/pg'

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({}),
        getCloudbaseContext: () => ({}),
    },
}))

interface Call { text: string; params: readonly unknown[] }

function executorReturning(rows: Array<Record<string, unknown>>): PgStoreExecutor & { calls: Call[] } {
    const calls: Call[] = []
    const query = async <T extends PgRow = PgRow>(text: string, params?: readonly unknown[]) => {
        calls.push({ text, params: params ?? [] })
        return { rows: rows as T[], rowCount: rows.length }
    }
    return { calls, query }
}

describe('PgKvStore 参数化与 CAS', () => {
    it('get 按命名空间与主键参数化查询并判过期', async () => {
        const ex = executorReturning([{ data: { status: 'ok' } }])
        const store = createPgKvStore({ executor: ex, now: () => 1000 })
        expect(await store.get('ns', 'id')).toEqual({ status: 'ok' })
        const call = ex.calls[0]
        expect(call?.text).toContain('$1')
        expect(call?.params).toEqual(['ns', 'id', 1000])
        expect(call?.text).toContain('expire_at > $3')
    })

    it('insert 以 RETURNING 行数判定是否创建成功', async () => {
        const created = executorReturning([{ id: 'id' }])
        const store = createPgKvStore({ executor: created, now: () => 1000 })
        expect(await store.insert('ns', 'id', { a: 1 })).toBe(true)

        const conflict = executorReturning([])
        const store2 = createPgKvStore({ executor: conflict, now: () => 1000 })
        expect(await store2.insert('ns', 'id', { a: 1 })).toBe(false)
    })

    it('incWhereLessThan 生成单条条件 UPDATE，值全部参数化', async () => {
        const ex = executorReturning([{ id: 'id' }])
        const store = createPgKvStore({ executor: ex, now: () => 1000 })
        expect(await store.incWhereLessThan('ns', 'id', 'count', 1, 5)).toBe(1)
        const call = ex.calls[0]
        expect(call?.text).toContain('UPDATE')
        expect(call?.text).toContain('$1')
        expect(call?.params).toContain(1)
        expect(call?.params).toContain(5)
    })

    it('校验异常统一为 PgSdkError', async () => {
        const ex = executorReturning([])
        const store = createPgKvStore({ executor: ex })
        await expect(store.get('', 'id')).rejects.toBeInstanceOf(PgSdkError)
        await expect(store.set('ns', 'id', { expireAt: 'bad' } as never, { expireAt: 'bad' as never })).rejects.toBeInstanceOf(PgSdkError)
    })

    it('removeExpired 对 limit 做正整数校验', async () => {
        const ex = executorReturning([])
        const store = createPgKvStore({ executor: ex })
        await expect(store.removeExpired(0)).rejects.toBeInstanceOf(PgSdkError)
        expect(await store.removeExpired(100)).toBe(0)
    })
})

describe('治理状态机适配器', () => {
    it('幂等存储条件写入以 RETURNING 行数映射布尔', async () => {
        const ex = executorReturning([{ id: 'id' }])
        const store = createPgIdempotencyStore(createPgKvStore({ executor: ex }), 'idem')
        expect(await store.replaceWhere('k', { status: 'pending' }, { status: 'done' })).toBe(true)
    })

    it('熔断存储条件更新映射受影响行数', async () => {
        const ex = executorReturning([{ id: 'id' }, { id: 'id2' }])
        const store = createPgCircuitStore(createPgKvStore({ executor: ex }), 'circuit')
        expect(await store.updateWhere('k', { state: 'closed' }, { state: 'open' })).toBe(2)
    })

    it('配额存储 incWhereLessThan 复用单条 CAS', async () => {
        const ex = executorReturning([])
        const store = createPgQuotaStore(createPgKvStore({ executor: ex }), 'quota')
        expect(await store.incWhereLessThan('k', 'used', 1, 10)).toBe(0)
    })

    it('限流器参数校验与窗口键', async () => {
        const ex = executorReturning([{ id: 'id' }])
        expect(() => createPgWindowLimiter(createPgKvStore({ executor: ex }), { namespace: 'rl', windowMs: 0, limit: 1 }))
            .toThrow(PgSdkError)
        expect(() => createPgWindowLimiter(createPgKvStore({ executor: ex }), { namespace: 'rl', windowMs: 1000, limit: 0 }))
            .toThrow(PgSdkError)
        const limiter = createPgWindowLimiter(createPgKvStore({ executor: ex }), {
            namespace: 'rl', windowMs: 1000, limit: 5, now: () => 2500,
        })
        await expect(limiter.consume('')).rejects.toBeInstanceOf(PgSdkError)
        expect(await limiter.consume('user-1')).toBe(true)
        const idParam = ex.calls.find((c) => c.text.includes('INSERT'))?.params[1]
        expect(idParam).toBe('user-1:2000')
    })
})
