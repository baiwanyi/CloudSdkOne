/**
 * 认证服务门面测试：覆盖方法透传、客户端缺失与 createTicket 的三个异常分支。
 * 复用约定：用可控桩 GoTrue 客户端验证参数与返回值原样透传，不发起真实认证请求。
 * 关键约束：createTicket 客户端不可用/方法缺失/返回非字符串分别归一为带码 CloudBaseSdkError。
 */
import { describe, expect, it, vi } from 'vitest'
import { AuthService } from '../modules/auth'
import { CloudBaseSdkError } from '../core'
import type { CloudBaseApp } from '../core'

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
