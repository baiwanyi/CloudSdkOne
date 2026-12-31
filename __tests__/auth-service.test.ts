/**
 * 认证服务门面测试：覆盖 V4 GoTrue 透传、V3 CloudBase Auth 守卫与 createTicket 异常分支。
 * 复用约定：用可控桩客户端验证参数与返回值原样透传，不发起真实认证请求。
 * 关键约束：createTicket 客户端不可用/方法缺失/返回非字符串分别归一为带码 CloudBaseSdkError；
 * V3 门面先用独有方法守卫确认客户端形态，避免把 GoTrue 实例误当 V3 使用。
 */
import { describe, expect, it, vi } from 'vitest'
import type { CloudBaseApp } from '../core'
import { CloudBaseSdkError } from '../core'
import { AuthService, CloudbaseAuthService } from '../modules/auth'

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({}),
        getCloudbaseContext: () => ({}),
    },
}))

function appWithAuth(client: unknown): CloudBaseApp {
    return { getAuth: () => client } as CloudBaseApp
}

describe('AuthService 方法透传', () => {
    it('signInWithPassword 原样透传参数并返回官方结果', async () => {
        const result = { data: { user: { id: 'u1' } }, error: null }
        const signInWithPassword = vi.fn().mockResolvedValue(result)
        const auth = new AuthService(appWithAuth({ signInWithPassword }))
        const credentials = { email: 'a@b.com', password: 'pwd' }
        expect(await auth.signInWithPassword(credentials)).toBe(result)
        expect(signInWithPassword).toHaveBeenCalledWith(credentials)
    })

    it('client getter 复用 app.getAuth 返回的实例', () => {
        const client = { getSession: vi.fn() }
        const auth = new AuthService(appWithAuth(client))
        expect(auth.client).toBe(client)
    })

    it('mfa getter 透传官方子门面', () => {
        const mfa = { enroll: vi.fn() }
        const auth = new AuthService(appWithAuth({ mfa }))
        expect(auth.mfa).toBe(mfa)
    })
})

describe('AuthService.createTicket', () => {
    it('成功时返回官方字符串票据', async () => {
        const createTicket = vi.fn().mockResolvedValue('ticket-xxx')
        const auth = new AuthService(appWithAuth({ createTicket }))
        const options = { refresh: 3600 }
        expect(await auth.createTicket('u1', options)).toBe('ticket-xxx')
        expect(createTicket).toHaveBeenCalledWith('u1', options)
    })

    it('客户端非对象时抛 AUTH_METHOD_NOT_SUPPORTED', async () => {
        const auth = new AuthService(appWithAuth(null))
        await expect(auth.createTicket('u1')).rejects.toMatchObject({ code: 'AUTH_METHOD_NOT_SUPPORTED' })
    })

    it('方法缺失时抛 AUTH_METHOD_NOT_SUPPORTED', async () => {
        const auth = new AuthService(appWithAuth({}))
        await expect(auth.createTicket('u1')).rejects.toMatchObject({ code: 'AUTH_METHOD_NOT_SUPPORTED' })
    })

    it('返回非字符串时抛 AUTH_TICKET_INVALID', async () => {
        const auth = new AuthService(appWithAuth({ createTicket: vi.fn().mockResolvedValue({ token: 'x' }) }))
        await expect(auth.createTicket('u1')).rejects.toMatchObject({ code: 'AUTH_TICKET_INVALID' })
    })

    it('上述异常均为 CloudBaseSdkError', async () => {
        const auth = new AuthService(appWithAuth({}))
        await expect(auth.createTicket('u1')).rejects.toBeInstanceOf(CloudBaseSdkError)
    })
})

/** 构造带 v3 独有方法的桩客户端 */
function v3Client(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        getVerification: vi.fn(),
        signInWithOtp: vi.fn(),
        reauthenticate: vi.fn(),
        getSession: vi.fn(),
        ...overrides,
    }
}

describe('CloudbaseAuthService 守卫与透传', () => {
    it('v3 客户端的 reauthenticate 原样透传 data.updateUser 闭包', async () => {
        const updateUser = vi.fn().mockResolvedValue({ data: { user: { id: 'u1' } }, error: null })
        const result = { data: { updateUser }, error: null }
        const reauthenticate = vi.fn().mockResolvedValue(result)
        const auth = new CloudbaseAuthService(appWithAuth(v3Client({ reauthenticate })))
        expect(await auth.reauthenticate()).toBe(result)
        expect(reauthenticate).toHaveBeenCalledWith()
    })

    it('v3 客户端的 signInWithOtp 原样透传 Authorization 参数', async () => {
        const result = { data: { verifyOtp: vi.fn() }, error: null }
        const signInWithOtp = vi.fn().mockResolvedValue(result)
        const auth = new CloudbaseAuthService(appWithAuth(v3Client({ signInWithOtp })))
        const credentials = { email: 'a@b.com', options: { shouldCreateUser: false } }
        expect(await auth.signInWithOtp(credentials)).toBe(result)
        expect(signInWithOtp).toHaveBeenCalledWith(credentials)
    })

    it('GoTrue 客户端缺少 v3 独有方法时抛 AUTH_UNAVAILABLE', () => {
        const auth = new CloudbaseAuthService(appWithAuth({ mfa: {}, signInWithOtp: vi.fn() }))
        expect(() => auth.client).toThrow(CloudBaseSdkError)
        expect(() => auth.client).toThrow('当前认证客户端不是 CloudBase Auth')
    })
})
