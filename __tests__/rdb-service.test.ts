/**
 * 关系型数据库门面测试：覆盖 from 入口与 rpc 薄转发的参数、返回值与错误分支。
 * 复用约定：用桩 app 注入官方 rdb 客户端与可等待查询对象，不触发真实网络请求。
 * 关键约束：本地 SDK 类型未声明 rdb().rpc()，门面须经运行时守卫后返回官方查询对象；
 * 不支持或非法响应须抛出 CloudBaseSdkError，而非透出非 Error 值。
 */
import { describe, expect, it, vi } from 'vitest'
import { RdbService } from '../modules/rdb/service'
import { CloudBaseSdkError } from '../core'

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({}),
        getCloudbaseContext: () => ({}),
    },
}))

interface QueryCall {
    method: string
    args: unknown[]
}

function createQuery(data: unknown): Record<string, unknown> {
    const calls: QueryCall[] = []
    const query: Record<string, unknown> = {
        then: (resolve: (value: unknown) => unknown): Promise<unknown> => Promise.resolve({ data, error: null }).then(resolve),
        select: (...args: unknown[]): unknown => {
            calls.push({ method: 'select', args })
            return query
        },
        eq: (...args: unknown[]): unknown => {
            calls.push({ method: 'eq', args })
            return query
        },
        order: (...args: unknown[]): unknown => {
            calls.push({ method: 'order', args })
            return query
        },
        limit: (...args: unknown[]): unknown => {
            calls.push({ method: 'limit', args })
            return query
        },
        single: (): unknown => query,
        maybeSingle: (): unknown => query,
    }
    return query
}

function createApp(client: unknown): { app: never; rpcMock: ReturnType<typeof vi.fn> } {
    const rpcMock = vi.fn<(name: string, params?: unknown, options?: unknown) => unknown>()
    const rdbClient = {
        ...(client === null ? {} : { rpc: rpcMock }),
        from: (table: string): unknown => ({ table }),
    }
    const app = { raw: { rdb: (): unknown => rdbClient } }
    return { app: app as never, rpcMock }
}

describe('RdbService.rpc', () => {
    it('透传函数名、参数与选项并返回可等待的官方查询对象', async () => {
        const query = createQuery([{ total: 3 }])
        const { app, rpcMock } = createApp({})
        rpcMock.mockReturnValue(query)

        const result = await new RdbService(app).rpc<{ total: number }[]>(
            'get_article_stats',
            { keyword: '云开发' },
            { count: 'exact', head: false },
        )

        expect(rpcMock).toHaveBeenCalledWith('get_article_stats', { keyword: '云开发' }, { count: 'exact', head: false })
        expect(result).toEqual({ data: [{ total: 3 }], error: null })
    })

    it('返回官方查询对象可继续链式调用', async () => {
        const query = createQuery([{ id: 1 }])
        const { app, rpcMock } = createApp({})
        rpcMock.mockReturnValue(query)

        const result = await new RdbService(app).rpc('search_articles', { keyword: '云开发' })
            .eq('status', 'published')
            .order('id', { ascending: false })
            .limit(5)

        expect(result.data).toEqual([{ id: 1 }])
    })

    it('官方客户端缺少 rpc 方法时抛出明确错误', () => {
        const { app } = createApp(null)
        try {
            new RdbService(app).rpc('fn')
            throw new Error('应当抛出 CloudBaseSdkError')
        } catch (error) {
            expect(CloudBaseSdkError.is(error)).toBe(true)
            if (CloudBaseSdkError.is(error)) expect(error.code).toBe('RDB_RPC_UNAVAILABLE')
        }
    })

    it('rpc 返回非查询对象时抛出明确错误', () => {
        const { app, rpcMock } = createApp({})
        rpcMock.mockReturnValue({ data: [], error: null })
        try {
            new RdbService(app).rpc('fn')
            throw new Error('应当抛出 CloudBaseSdkError')
        } catch (error) {
            expect(CloudBaseSdkError.is(error)).toBe(true)
            if (CloudBaseSdkError.is(error)) expect(error.code).toBe('RDB_RPC_RESPONSE_INVALID')
        }
    })
})
