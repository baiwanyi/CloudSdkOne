/**
 * 文档数据库门面测试：覆盖文档 ID 数字类型、结果与 total 归一、limit 默认值及 Geo/聚合能力。
 * 复用约定：仅用桩 app 验证门面逻辑，不发起真实网络请求。
 * 关键约束：数字文档 ID 须放行，get 须保留官方 total/requestId，limit 默认 100。
 */
import { describe, expect, it, vi } from 'vitest'
import { DatabaseService } from '../modules/database/service'
import { sanitizeLimit, validateDocId } from '../modules/database/guard'
import { CloudBaseSdkError } from '../core'

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({}),
        getCloudbaseContext: () => ({}),
    },
}))

interface CallRecord {
    method: string
    args: unknown[]
}

function createStub(getResult: unknown = { data: [{ _id: '1' }], total: 7, requestId: 'r1' }) {
    const calls: CallRecord[] = []
    const chain = new Proxy({}, {
        get: (_target, method: string) => {
            if (method === 'get' || method === 'count') return () => Promise.resolve(getResult)
            return (...args: unknown[]) => {
                calls.push({ method, args })
                return chain
            }
        },
    })
    const database = {
        collection: () => chain,
        command: Object.fromEntries(
            ['geoNear', 'geoWithin', 'geoIntersects', 'in', 'and', 'or'].map((name) => [name, () => ({ [name]: true })]),
        ),
        Geo: { Point: class {} },
    }
    const app = { raw: { database: () => database } }
    return { service: new DatabaseService(app as never), calls, chain }
}

describe('文档 ID 校验', () => {
    it('放行合法数字 ID', () => {
        expect(() => validateDocId(123)).not.toThrow()
    })

    it('拒绝非整数数字 ID', () => {
        try {
            validateDocId(1.5)
            throw new Error('应当抛出')
        } catch (error) {
            expect(CloudBaseSdkError.is(error)).toBe(true)
        }
    })
})

describe('分页默认值', () => {
    it('limit 缺省回退官方默认 100', () => {
        expect(sanitizeLimit(undefined)).toBe(100)
    })
})

describe('查询结果归一', () => {
    it('get 保留官方 total 与 requestId', async () => {
        const { service } = createStub()
        const result = await service.collection('todos').get()
        expect(result.total).toBe(7)
        expect(result.requestId).toBe('r1')
        expect(result.data).toHaveLength(1)
    })

    it('doc 使用数字 ID', () => {
        const { service, calls } = createStub()
        service.collection('todos').doc(42)
        expect(calls.some((call) => call.method === 'doc' && call.args[0] === 42)).toBe(true)
    })
})

describe('地理与逻辑操作符', () => {
    it('提供 geo/geoNear/geoWithin/geoIntersects', () => {
        const { service } = createStub()
        expect(service.geo).toBeDefined()
        expect(service.geoNear({ geometry: {} })).toBeDefined()
        expect(service.geoWithin({ geometry: {} })).toBeDefined()
        expect(service.geoIntersects({ geometry: {} })).toBeDefined()
    })

    it('compare 支持 in/and/or', () => {
        const { service } = createStub()
        expect(service.compare('in', [1, 2])).toBeDefined()
        expect(service.compare('and', [{}])).toBeDefined()
        expect(service.compare('or', [{}])).toBeDefined()
    })
})
