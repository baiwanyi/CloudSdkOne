/**
 * Bucket 存储门面测试：覆盖归属前缀校验、对象方法转发与签名有效期边界。
 * 复用约定：仅用桩 app 验证门面逻辑，不发起真实网络请求。
 * 关键约束：越权路径必须在调用官方方法前被拒绝，签名有效期必须在配置范围内。
 */
import { describe, expect, it, vi } from 'vitest'
import { BucketStorageService } from '../modules/storage/bucket-service'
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

function createStub(): { service: BucketStorageService; calls: CallRecord[] } {
    const calls: CallRecord[] = []
    const fileClient = new Proxy({}, {
        get: (_target, method: string) => (...args: unknown[]) => {
            calls.push({ method, args })
            if (method === 'createSignedUrl') return Promise.resolve({ data: { fullSignedURL: 'https://signed' }, error: null })
            if (method === 'upload') return Promise.resolve({ data: { id: '1', path: 'a', fullPath: 'b/a' }, error: null })
            if (method === 'getPublicUrl') return { data: { publicUrl: 'https://public' } }
            return Promise.resolve({ data: null, error: null })
        },
    })
    const app = {
        raw: {
            storage: {
                from: () => fileClient,
            },
        },
    }
    const service = new BucketStorageService(app as never, { bucket: 'b' })
    return { service, calls }
}

describe('BucketStorageService 归属前缀校验', () => {
    it('允许前缀内的对象路径并转发给官方方法', async () => {
        const { service, calls } = createStub()
        const result = await service.upload('users/u1/a.png', new Uint8Array([1]), { prefix: 'users/u1' })
        expect(result.data?.id).toBe('1')
        expect(calls[0]?.method).toBe('upload')
        expect(calls[0]?.args[0]).toBe('users/u1/a.png')
    })

    it('拒绝跨前缀路径且不调用官方方法', async () => {
        const { service, calls } = createStub()
        try {
            await service.upload('users/u2/a.png', new Uint8Array([1]), { prefix: 'users/u1' })
            throw new Error('应当抛出越权错误')
        } catch (error) {
            expect(CloudBaseSdkError.is(error)).toBe(true)
            if (CloudBaseSdkError.is(error)) expect(error.code).toBe('STORAGE_PATH_FORBIDDEN')
        }
        expect(calls).toHaveLength(0)
    })

    it('拒绝路径穿越', async () => {
        const { service } = createStub()
        try {
            await service.exists('users/u1/../secret', { prefix: 'users/u1' })
            throw new Error('应当抛出路径错误')
        } catch (error) {
            expect(CloudBaseSdkError.is(error)).toBe(true)
        }
    })
})

describe('BucketStorageService 签名有效期', () => {
    it('缺省有效期取配置下限', async () => {
        const { service, calls } = createStub()
        await service.createSignedUrl('users/u1/a.png', { prefix: 'users/u1' })
        expect(calls[0]?.args[1]).toBe(300)
    })

    it('超出上限的有效期被拒绝', async () => {
        const { service, calls } = createStub()
        try {
            await service.createSignedUrl('users/u1/a.png', { prefix: 'users/u1', expiresIn: 901 })
            throw new Error('应当抛出有效期错误')
        } catch (error) {
            expect(error).toBeInstanceOf(RangeError)
        }
        expect(calls).toHaveLength(0)
    })
})

describe('BucketStorageService 完整方法覆盖', () => {
    it('转发 copy/move/download/getPublicUrl 等方法', async () => {
        const { service, calls } = createStub()
        await service.copy('users/u1/a.png', 'users/u1/b.png', { prefix: 'users/u1' })
        await service.move('users/u1/b.png', 'users/u1/c.png', { prefix: 'users/u1' })
        const url = service.getPublicUrl('users/u1/c.png', { prefix: 'users/u1' })
        expect(url.data.publicUrl).toBe('https://public')
        expect(calls.map((call) => call.method)).toEqual(['copy', 'move', 'getPublicUrl'])
    })
})
