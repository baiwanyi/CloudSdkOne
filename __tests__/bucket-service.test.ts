/**
 * Bucket 存储门面测试：覆盖官方签名透传、可选前缀归属校验、客户端缓存与聚合工具。
 * 复用约定：仅用桩 app 验证门面逻辑，不发起真实网络请求。
 * 关键约束：方法参数与官方 app.storage.from(bucket) 签名一致（scope 改为构造配置 prefix）；
 * 越权路径必须在调用官方方法前被拒绝；同一客户端实例缓存后 throwOnError/setHeader 持续生效。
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

function createStub(prefix?: string): { service: BucketStorageService; calls: CallRecord[]; fromCalls: string[] } {
    const calls: CallRecord[] = []
    const fromCalls: string[] = []
    const fileClient: Record<string, unknown> = {
        upload: (...args: unknown[]): unknown => {
            calls.push({ method: 'upload', args })
            return Promise.resolve({ data: { id: '1', path: 'a', fullPath: 'b/a' }, error: null })
        },
        update: (...args: unknown[]): unknown => {
            calls.push({ method: 'update', args })
            return Promise.resolve({ data: { id: '1', path: 'a', fullPath: 'b/a' }, error: null })
        },
        download: (...args: unknown[]): unknown => {
            calls.push({ method: 'download', args })
            return Promise.resolve({ data: new Uint8Array([1]), error: null })
        },
        list: (...args: unknown[]): unknown => {
            calls.push({ method: 'list', args })
            return Promise.resolve({
                data: {
                    folders: [],
                    objects: [{ name: 'users/u1/a.png' }, { name: 'users/u1/b.png' }],
                    hasNext: false,
                },
                error: null,
            })
        },
        remove: (...args: unknown[]): unknown => {
            calls.push({ method: 'remove', args })
            const paths = args[0]
            return Promise.resolve({
                data: Array.isArray(paths) ? paths.map((path) => ({ name: path })) : [],
                error: null,
            })
        },
        copy: (...args: unknown[]): unknown => {
            calls.push({ method: 'copy', args })
            return Promise.resolve({ data: { path: 'users/u1/b.png' }, error: null })
        },
        move: (...args: unknown[]): unknown => {
            calls.push({ method: 'move', args })
            return Promise.resolve({ data: { message: 'moved' }, error: null })
        },
        info: (...args: unknown[]): unknown => {
            calls.push({ method: 'info', args })
            return Promise.resolve({ data: { name: 'users/u1/a.png' }, error: null })
        },
        exists: (...args: unknown[]): unknown => {
            calls.push({ method: 'exists', args })
            return Promise.resolve({ data: true, error: null })
        },
        createSignedUrl: (...args: unknown[]): unknown => {
            calls.push({ method: 'createSignedUrl', args })
            return Promise.resolve({
                data: { fullSignedURL: 'https://host/v1/storages/v1/storages/object/sign/b/a.png' },
                error: null,
            })
        },
        createSignedUrls: (...args: unknown[]): unknown => {
            calls.push({ method: 'createSignedUrls', args })
            return Promise.resolve({
                data: [{
                    path: 'users/u1/a.png',
                    fullSignedURL: 'https://host/v1/storages/v1/storages/object/sign/b/a.png',
                    error: null,
                }],
                error: null,
            })
        },
        createSignedUploadUrl: (...args: unknown[]): unknown => {
            calls.push({ method: 'createSignedUploadUrl', args })
            return Promise.resolve({
                data: {
                    fullSignedURL: 'https://host/v1/storages/v1/storages/object/upload/sign/b/a',
                    token: 'token',
                    path: 'a',
                },
                error: null,
            })
        },
        uploadToSignedUrl: (...args: unknown[]): unknown => {
            calls.push({ method: 'uploadToSignedUrl', args })
            return Promise.resolve({ data: { path: 'a', fullPath: 'b/a' }, error: null })
        },
        getPublicUrl: (...args: unknown[]): unknown => {
            calls.push({ method: 'getPublicUrl', args })
            return { data: { publicUrl: 'https://public' } }
        },
        throwOnError: (): unknown => {
            calls.push({ method: 'throwOnError', args: [] })
            return fileClient
        },
        setHeader: (...args: unknown[]): unknown => {
            calls.push({ method: 'setHeader', args })
            return fileClient
        },
    }
    const app = {
        raw: {
            storage: {
                from: (bucketId: string): unknown => {
                    fromCalls.push(bucketId)
                    return fileClient
                },
            },
        },
    }
    const service = new BucketStorageService(app as never, {
        bucket: 'b',
        ...(prefix === undefined ? {} : { prefix }),
    })
    return { service, calls, fromCalls }
}

async function expectSdkError(handler: () => unknown, code: string): Promise<void> {
    try {
        await handler()
    } catch (error) {
        expect(CloudBaseSdkError.is(error)).toBe(true)
        if (CloudBaseSdkError.is(error)) expect(error.code).toBe(code)
        return
    }
    throw new Error(`预期抛出 ${code}`)
}

describe('BucketStorageService 官方签名透传', () => {
    it('upload/update/download/list/remove/copy/move/info/exists 与官方参数一致', async () => {
        const { service, calls } = createStub()
        const body = new Uint8Array([1, 2])
        const options = { contentType: 'image/png', upsert: true }
        await service.upload('users/u1/a.png', body, options)
        expect(calls[0]).toEqual({ method: 'upload', args: ['users/u1/a.png', body, options] })

        await service.update('users/u1/a.png', body, { contentType: 'image/png' })
        expect(calls[1]).toEqual({ method: 'update', args: ['users/u1/a.png', body, { contentType: 'image/png' }] })

        await service.download('users/u1/a.png', { download: 'a.png' }, { cache: 'no-store' })
        expect(calls[2]).toEqual({ method: 'download', args: ['users/u1/a.png', { download: 'a.png' }, { cache: 'no-store' }] })

        await service.list('users/u1', { limit: 20, withDelimiter: true }, { signal: undefined })
        expect(calls[3]).toEqual({
            method: 'list',
            args: ['users/u1', { limit: 20, withDelimiter: true }, { signal: undefined }],
        })

        await service.remove(['users/u1/a.png'])
        expect(calls[4]).toEqual({ method: 'remove', args: [['users/u1/a.png']] })

        await service.copy('users/u1/a.png', 'users/u1/b.png', { upsert: true })
        expect(calls[5]).toEqual({ method: 'copy', args: ['users/u1/a.png', 'users/u1/b.png', { upsert: true }] })

        await service.move('users/u1/a.png', 'users/u1/b.png')
        expect(calls[6]).toEqual({ method: 'move', args: ['users/u1/a.png', 'users/u1/b.png', undefined] })

        await service.info('users/u1/a.png')
        expect(calls[7]).toEqual({ method: 'info', args: ['users/u1/a.png'] })

        await service.exists('users/u1/a.png')
        expect(calls[8]).toEqual({ method: 'exists', args: ['users/u1/a.png'] })
    })

    it('签名 URL 方法按官方 (path, expiresIn, options?) 调用且不施加 900 秒上限', async () => {
        const { service, calls } = createStub()
        const signed = await service.createSignedUrl('users/u1/a.png', 3600, { download: 'a.png' })
        expect(signed).toEqual({
            data: { fullSignedURL: 'https://host/v1/storages/object/sign/b/a.png' },
            error: null,
        })
        expect(calls[0]).toEqual({ method: 'createSignedUrl', args: ['users/u1/a.png', 3600, { download: 'a.png' }] })

        const signedBatch = await service.createSignedUrls(['users/u1/a.png'], 1800, { download: true })
        expect(signedBatch).toEqual({
            data: [{ path: 'users/u1/a.png', fullSignedURL: 'https://host/v1/storages/object/sign/b/a.png', error: null }],
            error: null,
        })
        expect(calls[1]).toEqual({ method: 'createSignedUrls', args: [['users/u1/a.png'], 1800, { download: true }] })

        const signedUpload = await service.createSignedUploadUrl('users/u1/a.png', { upsert: true })
        expect(signedUpload).toEqual({
            data: {
                fullSignedURL: 'https://host/v1/storages/object/upload/sign/b/a',
                token: 'token',
                path: 'a',
            },
            error: null,
        })
        expect(calls[2]).toEqual({ method: 'createSignedUploadUrl', args: ['users/u1/a.png', { upsert: true }] })

        await service.uploadToSignedUrl('users/u1/a.png', 'token', new Uint8Array([1]), { upsert: true })
        expect(calls[3]).toEqual({
            method: 'uploadToSignedUrl',
            args: ['users/u1/a.png', 'token', new Uint8Array([1]), { upsert: true }],
        })

        const url = service.getPublicUrl('users/u1/a.png', { download: 'a.png' })
        expect(url).toEqual({ data: { publicUrl: 'https://public' } })
        expect(calls[4]).toEqual({ method: 'getPublicUrl', args: ['users/u1/a.png', { download: 'a.png' }] })
    })
})

describe('BucketStorageService 未配置前缀时的基础路径校验', () => {
    it('list 拒绝非法路径且不调用官方方法', async () => {
        const { service, calls } = createStub()
        for (const path of ['/absolute', 'a//b', 'a/../b', 'cloud://bucket/x']) {
            await expectSdkError(() => service.list(path), 'STORAGE_INVALID_PATH')
        }
        expect(calls.filter((call) => call.method === 'list')).toHaveLength(0)
    })

    it('list 允许省略路径、合法前缀与结尾斜杠', async () => {
        const { service, calls } = createStub()
        await service.list()
        await service.list('users/u1')
        await service.list('users/u1/')
        expect(calls.filter((call) => call.method === 'list')).toHaveLength(3)
    })
})

describe('BucketStorageService 归属前缀校验（构造配置 prefix）', () => {
    it('允许前缀内路径并转发给官方方法', async () => {
        const { service, calls } = createStub('users/u1')
        const result = await service.upload('users/u1/a.png', new Uint8Array([1]))
        expect(result.data?.id).toBe('1')
        expect(calls[0]?.method).toBe('upload')
        expect(calls[0]?.args[0]).toBe('users/u1/a.png')
    })

    it('拒绝跨前缀路径且不调用官方方法', async () => {
        const { service, calls } = createStub('users/u1')
        await expectSdkError(() => service.upload('users/u2/a.png', new Uint8Array([1])), 'STORAGE_PATH_FORBIDDEN')
        await expectSdkError(() => service.remove(['users/u1/a.png', 'users/u2/b.png']), 'STORAGE_PATH_FORBIDDEN')
        expect(calls).toHaveLength(0)
    })

    it('拒绝路径穿越', async () => {
        const { service } = createStub('users/u1')
        await expectSdkError(() => service.exists('users/u1/../secret'), 'STORAGE_INVALID_PATH')
    })

    it('list 允许省略路径、等于前缀或位于前缀之下，越权前缀被拒绝', async () => {
        const { service, calls } = createStub('users/u1')
        await service.list()
        expect(calls[0]?.args[0]).toBe('users/u1')
        await service.list('users/u1/photos')
        expect(calls[1]?.args[0]).toBe('users/u1/photos')
        await service.list('users/u1/')
        expect(calls[2]?.args[0]).toBe('users/u1/')
        await expectSdkError(() => service.list('users/u2'), 'STORAGE_PATH_FORBIDDEN')
        expect(calls).toHaveLength(3)
    })
})

describe('BucketStorageService 客户端缓存与链式配置', () => {
    it('缓存同一 Bucket 客户端，throwOnError/setHeader 返回门面自身且持续生效', async () => {
        const { service, calls, fromCalls } = createStub()
        const chained = service.throwOnError()
        expect(chained).toBe(service)
        expect(service.setHeader('X-Custom', '1')).toBe(service)
        expect(calls.map((call) => call.method)).toEqual(['throwOnError', 'setHeader'])
        expect(calls[1]?.args).toEqual(['X-Custom', '1'])

        await service.upload('users/u1/a.png', new Uint8Array([1]))
        await service.exists('users/u1/a.png')
        expect(fromCalls).toEqual(['b'])
    })
})

describe('BucketStorageService 聚合工具', () => {
    it('listPaths 翻页遍历前缀内对象并校验返回路径', async () => {
        const { service } = createStub()
        const result = await service.listPaths('users/u1/')
        expect(result).toEqual({
            paths: ['users/u1/a.png', 'users/u1/b.png'],
            isTruncated: false,
        })
    })

    it('cleanupOrphans 只删除未被引用的对象', async () => {
        const { service, calls } = createStub()
        const result = await service.cleanupOrphans({
            prefix: 'users/u1',
            isReferenced: (path): boolean => path.endsWith('a.png'),
        })
        expect(result).toEqual({
            scanned: 2,
            orphans: ['users/u1/b.png'],
            deleted: ['users/u1/b.png'],
            isTruncated: false,
        })
        const removeCall = calls.find((call) => call.method === 'remove')
        expect(removeCall?.args).toEqual([['users/u1/b.png']])
    })

    it('配置 prefix 时 listPaths/cleanupOrphans 拒绝越权扫描前缀', async () => {
        const { service, calls } = createStub('users/u1')
        await expectSdkError(() => service.listPaths('users/u2'), 'STORAGE_PATH_FORBIDDEN')
        await expectSdkError(
            () => service.cleanupOrphans({ prefix: 'users/u2', isReferenced: () => true }),
            'STORAGE_PATH_FORBIDDEN',
        )
        expect(calls.filter((call) => call.method === 'list')).toHaveLength(0)
    })

    it('配置 prefix 时允许等于前缀（含尾部斜杠）的扫描前缀', async () => {
        const { service } = createStub('users/u1')
        await expect(service.listPaths('users/u1')).resolves.toBeDefined()
        await expect(service.listPaths('users/u1/')).resolves.toBeDefined()
    })

    it('cleanupOrphans 的 deleted 只含官方 remove 实际删除的对象', async () => {
        const calls: CallRecord[] = []
        const fileClient = {
            list: (): unknown => Promise.resolve({
                data: {
                    objects: [{ name: 'users/u1/a.png' }, { name: 'users/u1/b.png' }],
                    hasNext: false,
                },
                error: null,
            }),
            // 官方只确认删除了 b.png，a.png 虽请求但未确认
            remove: (paths: unknown[]): unknown => {
                calls.push({ method: 'remove', args: [paths] })
                return Promise.resolve({ data: [{ name: 'users/u1/b.png' }], error: null })
            },
        }
        const app = { raw: { storage: { from: (): unknown => fileClient } } }
        const service = new BucketStorageService(app as never, { bucket: 'b' })
        const result = await service.cleanupOrphans({
            prefix: 'users/u1',
            isReferenced: (): boolean => false,
        })
        expect(result.orphans).toEqual(['users/u1/a.png', 'users/u1/b.png'])
        expect(result.deleted).toEqual(['users/u1/b.png'])
        expect(calls).toHaveLength(1)
    })
})
