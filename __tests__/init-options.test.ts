/**
 * 初始化配置映射测试：覆盖公开配置到官方 init 入参的转换、默认值与敏感字段处理。
 * 复用约定：buildInitOptions 为纯函数，测试传入内存存储桩，不触发 SDK 初始化。
 * 关键约束：credentials 必须映射为官方 snake_case，context/lang 仅经 Reflect 注入。
 */
import { describe, expect, it, vi } from 'vitest'
import { buildInitOptions, type MemoryStorage } from '../core/init-options'
import { createPersistentStorage } from '../core/memory-storage'

const storage: MemoryStorage = {
    mode: 'memory',
    getItem: async () => null,
    setItem: async () => undefined,
    removeItem: async () => undefined,
    clear: () => undefined,
    getItemSync: () => null,
    setItemSync: () => undefined,
    removeItemSync: () => undefined,
}

describe('buildInitOptions', () => {
    it('映射环境、密钥与接入模式并给出官方默认认证行为', () => {
        const options = buildInitOptions({
            env: 'env-1', secretId: 'id', secretKey: 'key', sessionToken: 'token',
            region: 'ap-gz', timeout: 1000, accessKey: 'ak',
        }, storage)
        expect(options).toMatchObject({
            env: 'env-1',
            secretId: 'id',
            secretKey: 'key',
            sessionToken: 'token',
            region: 'ap-gz',
            timeout: 1000,
            accessKey: 'ak',
            endPointMode: 'GATEWAY',
            persistence: 'local',
            auth: { detectSessionInUrl: true },
        })
        expect(options['storage']).toBe(storage)
    })

    it('Node 云函数环境可省略 env，不向 init 注入空 env', () => {
        const options = buildInitOptions({}, storage)
        expect(options).not.toHaveProperty('env')
        expect(options['persistence']).toBe('local')
    })

    it('显式网关接入方式透传给 SDK', () => {
        const options = buildInitOptions({ env: 'env-1', access: 'public' }, storage)
        expect(options['access']).toBe('public')
    })

    it('透传 debug、useWxCloud 与认证字段', () => {
        const options = buildInitOptions({
            env: 'env-1',
            debug: true,
            useWxCloud: true,
            persistence: 'session',
            auth: {
                detectSessionInUrl: () => false,
                persistSession: false,
                autoRefreshToken: false,
                flowType: 'pkce',
                emitEvent: false,
            },
        }, storage)
        expect(options['debug']).toBe(true)
        expect(options['useWxCloud']).toBe(true)
        expect(options['persistence']).toBe('session')
        expect(options['auth']).toEqual({
            detectSessionInUrl: expect.any(Function),
            persistSession: false,
            autoRefreshToken: false,
            flowType: 'pkce',
            emitEvent: false,
        })
    })

    it('把自定义登录私钥映射为官方 snake_case', () => {
        const options = buildInitOptions({
            env: 'env-1',
            credentials: { privateKey: 'pk', privateKeyId: 'kid', envId: 'env-1' },
        }, storage)
        expect(options['credentials']).toEqual({ private_key: 'pk', private_key_id: 'kid', env_id: 'env-1' })
    })

    it('透传语言与云函数上下文', () => {
        const context = { eventID: 'e1' }
        const options = buildInitOptions({ env: 'env-1', lang: 'zh-CN', context }, storage)
        expect(options['lang']).toBe('zh-CN')
        expect(options['context']).toBe(context)
    })

    it('认证配置可覆盖默认值并透传 GoTrue 扩展参数', () => {
        const options = buildInitOptions({
            env: 'env-1',
            persistence: 'session',
            auth: {
                detectSessionInUrl: false,
                autoRefreshToken: false,
                flowType: 'pkce',
                emitEvent: false,
            },
        }, storage)
        expect(options['persistence']).toBe('session')
        expect(options['auth']).toEqual({
            detectSessionInUrl: false,
            autoRefreshToken: false,
            flowType: 'pkce',
            emitEvent: false,
        })
    })

    it('透传 authMode 与 throw，使业务错误按配置抛错或返回对象', () => {
        const options = buildInitOptions({
            env: 'env-1',
            authMode: 'cloudbase',
            throw: true,
        }, storage)
        expect(options['authMode']).toBe('cloudbase')
        expect(options['throw']).toBe(true)
    })

    it('缺省 authMode/throw 时不写入，交由官方按 supabase 默认推导', () => {
        const options = buildInitOptions({ env: 'env-1' }, storage)
        expect(options).not.toHaveProperty('authMode')
        expect(options).not.toHaveProperty('throw')
    })

    it('显式 throw=false 时仍透传，不被忽略', () => {
        const options = buildInitOptions({ env: 'env-1', throw: false }, storage)
        expect(options['throw']).toBe(false)
    })

    it('auth 扩展字段原样透传给官方', () => {
        const options = buildInitOptions({
            env: 'env-1',
            auth: {
                storageKey: 'custom-auth-key',
                queryParams: { tenant: 't1' },
                skipAutoInitialize: true,
            },
        }, storage)
        expect(options['auth']).toEqual({
            detectSessionInUrl: true,
            storageKey: 'custom-auth-key',
            queryParams: { tenant: 't1' },
            skipAutoInitialize: true,
        })
    })

    it('auth 显式 undefined 字段不写入', () => {
        const options = buildInitOptions({
            env: 'env-1',
            auth: { persistSession: undefined, flowType: 'pkce' },
        }, storage)
        expect(options['auth']).toEqual({ detectSessionInUrl: true, flowType: 'pkce' })
    })
})

describe('createPersistentStorage', () => {
    it('persistence 为 none 时返回内存存储', async () => {
        const store = createPersistentStorage('none', 'env-x')
        expect(store.mode).toBe('sync')
        await store.setItem('token', 't1')
        expect(await store.getItem('token')).toBe('t1')
        store.removeItemSync('token')
        expect(store.getItemSync('token')).toBeNull()
    })

    it('浏览器 local 模式使用 localStorage 并按环境隔离键名', async () => {
        const backing = new Map<string, string>()
        const webStorage = {
            get length() {
                return backing.size
            },
            key: (index: number): string | null => Array.from(backing.keys())[index] ?? null,
            getItem: (key: string): string | null => backing.get(key) ?? null,
            setItem: (key: string, value: string): void => {
                backing.set(key, value)
            },
            removeItem: (key: string): void => {
                backing.delete(key)
            },
        }
        vi.stubGlobal('window', { localStorage: webStorage, sessionStorage: webStorage })
        const store = createPersistentStorage('local', 'env-y')
        await store.setItem('session', 's1')
        expect(backing.get('env-y\u0000session')).toBe('s1')
        expect(store.getItemSync('session')).toBe('s1')
        store.clear()
        expect(backing.size).toBe(0)
        vi.unstubAllGlobals()
    })
})
