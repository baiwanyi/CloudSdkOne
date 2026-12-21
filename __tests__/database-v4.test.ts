/**
 * 文档数据库门面测试：覆盖文档 ID 数字类型、结果与 total 归一、limit 默认值及 Geo/聚合能力。
 * 复用约定：仅用桩 app 验证门面逻辑，不发起真实网络请求。
 * 关键约束：数字文档 ID 须放行，get 须保留官方 total/requestId，limit 默认 100。
 */
import { describe, expect, it, vi } from 'vitest'
import { DatabaseService } from '../modules/database/service'
import { CloudBaseApp } from '../core'
import { sanitizeLimit, validateDocId } from '../modules/database/guard'
import { CloudBaseSdkError } from '../core'

const databaseMock = vi.fn<(config?: unknown) => unknown>(() => ({}))

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({ database: databaseMock }),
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
        RegExp: (...args: unknown[]) => {
            calls.push({ method: 'RegExp', args })
            return { regexp: true }
        },
        serverDate: (...args: unknown[]) => {
            calls.push({ method: 'serverDate', args })
            return { serverDate: true }
        },
    }
    const app = { raw: { database: () => database } }
    return { service: new DatabaseService(app as never), calls, chain }
}

describe('文档 ID 校验', () => {
    it('放行合法数字 ID', () => {
        expect(() => validateDocId(123)).not.toThrow()
    })

    it('放行邮箱、中文等合法字符串 ID', () => {
        expect(() => validateDocId('user@example.com')).not.toThrow()
        expect(() => validateDocId('用户-1')).not.toThrow()
    })

    it('拒绝非整数数字 ID 与路径穿越字符', () => {
        for (const id of [1.5, '../secret', 'a/b', 'a\\b']) {
            try {
                validateDocId(id)
                throw new Error('应当抛出')
            } catch (error) {
                expect(CloudBaseSdkError.is(error)).toBe(true)
            }
        }
    })
})

describe('分页默认值', () => {
    it('limit 缺省回退官方默认 100', () => {
        expect(sanitizeLimit(undefined)).toBe(100)
    })

    it('limit 上限钳制到 1000 并取整', () => {
        expect(sanitizeLimit(5000)).toBe(1000)
        expect(sanitizeLimit(20.9)).toBe(20)
    })

    it('limit 非有限值回退默认值', () => {
        expect(sanitizeLimit(Number.POSITIVE_INFINITY)).toBe(100)
        expect(sanitizeLimit(Number.NaN)).toBe(100)
    })

    it('limit 非正值抛错，避免全量导出', () => {
        for (const value of [0, -1]) {
            try {
                sanitizeLimit(value)
                throw new Error('应当抛出')
            } catch (error) {
                expect(CloudBaseSdkError.is(error)).toBe(true)
                if (CloudBaseSdkError.is(error)) expect(error.code).toBe('DB_INVALID_LIMIT')
            }
        }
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

describe('字段校验与操作符签名', () => {
    it('允许 _id 投影与排序，不再额外限制下划线开头字段', () => {
        const { service } = createStub()
        expect(() => service.collection('todos').where({}).field({ _id: true }).orderBy('_id')).not.toThrow()
    })

    it('regexp 使用 { regexp, options } 对象入参并透传给官方 RegExp', () => {
        const { service, calls } = createStub()
        service.regexp({ regexp: 'abc', options: 'i' })
        expect(calls.find((call) => call.method === 'RegExp')?.args).toEqual([{ regexp: 'abc', options: 'i' }])
    })

    it('serverDate 使用 { offset } 对象入参并透传给官方 serverDate', () => {
        const { service, calls } = createStub()
        service.serverDate({ offset: 1000 })
        expect(calls.find((call) => call.method === 'serverDate')?.args).toEqual([{ offset: 1000 }])
    })

    it('不再暴露已废弃的 watch API', () => {
        const { service } = createStub()
        expect('watch' in service.collection('todos')).toBe(false)
    })
})

describe('业务错误码处理', () => {
    it('响应体含 code 时抛出 CloudBaseSdkError 而非归一为成功空结果', async () => {
        const failure = { code: 'PERMISSION_DENIED', message: '无读取权限', requestId: 'req-deny' }
        const chain = {
            get: () => Promise.resolve(failure),
            doc: () => ({ update: () => Promise.resolve(failure) }),
        }
        const database = { collection: () => chain }
        const service = new DatabaseService({ raw: { database: () => database } } as never)

        for (const handler of [
            () => service.collection('todos').get(),
            () => service.collection('todos').doc('1').update({ a: 1 }),
        ]) {
            try {
                await handler()
                throw new Error('应当抛出 CloudBaseSdkError')
            } catch (error) {
                expect(CloudBaseSdkError.is(error)).toBe(true)
                if (CloudBaseSdkError.is(error)) {
                    expect(error.code).toBe('PERMISSION_DENIED')
                    expect(error.message).toBe('无读取权限')
                    expect(error.requestId).toBe('req-deny')
                }
            }
        }
    })
})

describe('数据库实例配置', () => {
    it('CloudBaseApp.getDatabase 与 DatabaseService 构造配置透传给官方 database(config)', () => {
        const config = { instance: 'instance-1', database: 'db-1' }
        const app = CloudBaseApp.getInstance({ env: 'db-config-env' })
        databaseMock.mockClear()

        app.getDatabase(config)
        expect(databaseMock).toHaveBeenCalledWith(config)

        const service = new DatabaseService(app, config)
        expect(service.raw).toBeDefined()
        expect(databaseMock).toHaveBeenLastCalledWith(config)

        expect(new DatabaseService(app).raw).toBeDefined()
        expect(databaseMock).toHaveBeenLastCalledWith()
    })
})

describe('事务入口', () => {
    function createTransactionStub() {
        const calls: CallRecord[] = []
        const docChain = new Proxy({}, {
            get: (_target, method: string) => (...args: unknown[]) => {
                calls.push({ method, args })
                return Promise.resolve({ updated: 1 })
            },
        })
        const transaction = {
            collection: () => ({ doc: () => docChain }),
        }
        const runTransaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>, times?: number) => {
            calls.push({ method: 'runTransaction', args: [times] })
            return callback(transaction)
        })
        const app = { raw: { database: () => ({ runTransaction }) } }
        return { service: new DatabaseService(app as never), calls, runTransaction }
    }

    it('times 作为位置参数透传给官方 runTransaction', async () => {
        const { service, runTransaction } = createTransactionStub()
        await service.runTransaction(async () => 'ok', 5)
        expect(runTransaction).toHaveBeenCalledTimes(1)
        expect(runTransaction.mock.calls[0]?.[1]).toBe(5)
    })

    it('times 缺省时回退默认值 3', async () => {
        const { service, runTransaction } = createTransactionStub()
        await service.runTransaction(async () => 'ok')
        expect(runTransaction.mock.calls[0]?.[1]).toBe(3)
    })

    it('拒绝非整数与负数 times', async () => {
        const { service } = createTransactionStub()
        for (const times of [1.5, -1, Number.NaN]) {
            try {
                await service.runTransaction(async () => 'ok', times)
                throw new Error('应当抛出')
            } catch (error) {
                expect(CloudBaseSdkError.is(error)).toBe(true)
            }
        }
    })

    it('事务内 doc().create() 透传底层 create 且不重试', async () => {
        const { service, calls } = createTransactionStub()
        const result = await service.runTransaction(async (tx) => (
            tx.collection('orders').doc('order-123').create({ amount: 100 })
        ))
        expect(result).toEqual({ updated: 1 })
        const createCall = calls.find((call) => call.method === 'create')
        expect(createCall).toBeDefined()
        expect(createCall?.args[0]).toEqual({ amount: 100 })
    })
})
