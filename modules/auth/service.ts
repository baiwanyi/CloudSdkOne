/**
 * 认证服务门面：把官方 GoTrue 客户端的全部认证能力收口到统一入口。
 * 复用约定：方法签名与返回值保持官方 { data, error } 语义，不重复实现认证逻辑；
 * 底层客户端由 CloudBaseApp.getAuth() 同步取得并复用。
 * 关键约束：本门面只做透传与类型收窄，不改变官方错误契约；mfa 由独立子门面暴露；
 * createTicket 为 Node 端能力，客户端未提供该方法时抛出明确错误。
 */
import type { CloudBaseApp, SdkAuth } from '../../core'
import type { CreateTicketOptions } from '../../types'
import { CloudBaseSdkError } from '../../core'

/** 认证客户端实例类型（GoTrue） */
export type AuthClientInstance = SdkAuth

/**
 * 认证服务门面：覆盖登录、会话、用户、身份源、密码、验证、多因素与声明校验。
 * 每个方法原样透传官方客户端，返回官方 Result 形状，便于消费端沿用统一判别。
 */
export class AuthService {
    private readonly app: CloudBaseApp

    constructor(app: CloudBaseApp) {
        this.app = app
    }

    /** 取得底层官方 GoTrue 客户端 */
    get client(): AuthClientInstance {
        return this.app.getAuth()
    }

    /** 邮箱或手机号 + 密码注册 */
    signUp(credentials: Parameters<AuthClientInstance['signUp']>[0]): ReturnType<AuthClientInstance['signUp']> {
        return this.client.signUp(credentials)
    }

    /** 匿名登录 */
    signInAnonymously(credentials?: Parameters<AuthClientInstance['signInAnonymously']>[0]): ReturnType<AuthClientInstance['signInAnonymously']> {
        return this.client.signInAnonymously(credentials)
    }

    /** 邮箱或手机号 + 密码登录 */
    signInWithPassword(credentials: Parameters<AuthClientInstance['signInWithPassword']>[0]): ReturnType<AuthClientInstance['signInWithPassword']> {
        return this.client.signInWithPassword(credentials)
    }

    /** 发送一次性验证码或魔法链接（不建立会话） */
    signInWithOtp(credentials: Parameters<AuthClientInstance['signInWithOtp']>[0]): ReturnType<AuthClientInstance['signInWithOtp']> {
        return this.client.signInWithOtp(credentials)
    }

    /** 校验一次性验证码并建立会话 */
    verifyOtp(params: Parameters<AuthClientInstance['verifyOtp']>[0]): ReturnType<AuthClientInstance['verifyOtp']> {
        return this.client.verifyOtp(params)
    }

    /** 重新发送验证码 */
    resend(credentials: Parameters<AuthClientInstance['resend']>[0]): ReturnType<AuthClientInstance['resend']> {
        return this.client.resend(credentials)
    }

    /** 第三方 OAuth 登录跳转 */
    signInWithOAuth(credentials: Parameters<AuthClientInstance['signInWithOAuth']>[0]): ReturnType<AuthClientInstance['signInWithOAuth']> {
        return this.client.signInWithOAuth(credentials)
    }

    /** 微信 OpenID 登录 */
    signInWithOpenId(credentials?: Parameters<AuthClientInstance['signInWithOpenId']>[0]): ReturnType<AuthClientInstance['signInWithOpenId']> {
        return this.client.signInWithOpenId(credentials)
    }

    /** 微信小程序手机号授权登录 */
    signInWithPhoneAuth(credentials: Parameters<AuthClientInstance['signInWithPhoneAuth']>[0]): ReturnType<AuthClientInstance['signInWithPhoneAuth']> {
        return this.client.signInWithPhoneAuth(credentials)
    }

    /** SAML 身份源登录 */
    signInWithSAML(credentials: Parameters<AuthClientInstance['signInWithSAML']>[0]): ReturnType<AuthClientInstance['signInWithSAML']> {
        return this.client.signInWithSAML(credentials)
    }

    /** SSO 登录（providerId 或 domain 二选一） */
    signInWithSSO(params: Parameters<AuthClientInstance['signInWithSSO']>[0]): ReturnType<AuthClientInstance['signInWithSSO']> {
        return this.client.signInWithSSO(params)
    }

    /** CAS 身份源登录 */
    signInWithCAS(credentials: Parameters<AuthClientInstance['signInWithCAS']>[0]): ReturnType<AuthClientInstance['signInWithCAS']> {
        return this.client.signInWithCAS(credentials)
    }

    /** CAS 票据换会话 */
    exchangeTicketForSession(ticket: string, options?: Parameters<AuthClientInstance['exchangeTicketForSession']>[1]): ReturnType<AuthClientInstance['exchangeTicketForSession']> {
        return this.client.exchangeTicketForSession(ticket, options)
    }

    /** 自定义登录票据登录 */
    signInWithCustomTicket(credentials: Parameters<AuthClientInstance['signInWithCustomTicket']>[0]): ReturnType<AuthClientInstance['signInWithCustomTicket']> {
        return this.client.signInWithCustomTicket(credentials)
    }

    /** ID Token 登录 */
    signInWithIdToken(credentials: Parameters<AuthClientInstance['signInWithIdToken']>[0]): ReturnType<AuthClientInstance['signInWithIdToken']> {
        return this.client.signInWithIdToken(credentials)
    }

    /** OAuth 回跳 code 换取会话 */
    exchangeCodeForSession(authCode: string, options?: Parameters<AuthClientInstance['exchangeCodeForSession']>[1]): ReturnType<AuthClientInstance['exchangeCodeForSession']> {
        return this.client.exchangeCodeForSession(authCode, options)
    }

    /** 用已有 access/refresh token 恢复会话 */
    setSession(currentSession: Parameters<AuthClientInstance['setSession']>[0]): ReturnType<AuthClientInstance['setSession']> {
        return this.client.setSession(currentSession)
    }

    /** 读取当前会话 */
    getSession(): ReturnType<AuthClientInstance['getSession']> {
        return this.client.getSession()
    }

    /** 读取当前用户（可校验指定 JWT） */
    getUser(jwt?: string): ReturnType<AuthClientInstance['getUser']> {
        return this.client.getUser(jwt)
    }

    /** 更新当前用户资料 */
    updateUser(attributes: Parameters<AuthClientInstance['updateUser']>[0], options?: Parameters<AuthClientInstance['updateUser']>[1]): ReturnType<AuthClientInstance['updateUser']> {
        return this.client.updateUser(attributes, options)
    }

    /** 刷新会话 */
    refreshSession(currentSession?: Parameters<AuthClientInstance['refreshSession']>[0]): ReturnType<AuthClientInstance['refreshSession']> {
        return this.client.refreshSession(currentSession)
    }

    /** 退出登录 */
    signOut(options?: Parameters<AuthClientInstance['signOut']>[0]): ReturnType<AuthClientInstance['signOut']> {
        return this.client.signOut(options)
    }

    /** 监听认证状态变化 */
    onAuthStateChange(callback: Parameters<AuthClientInstance['onAuthStateChange']>[0]): ReturnType<AuthClientInstance['onAuthStateChange']> {
        return this.client.onAuthStateChange(callback)
    }

    /** 校验 JWT 并返回声明 */
    getClaims(jwt?: string, options?: Parameters<AuthClientInstance['getClaims']>[1]): ReturnType<AuthClientInstance['getClaims']> {
        return this.client.getClaims(jwt, options)
    }

    /** 发送重置密码邮件 */
    resetPasswordForEmail(email: string, options?: Parameters<AuthClientInstance['resetPasswordForEmail']>[1]): ReturnType<AuthClientInstance['resetPasswordForEmail']> {
        return this.client.resetPasswordForEmail(email, options)
    }

    /** 向已确认邮箱/手机号发送验证码，作为 nonce 传给 updateUser 完成敏感操作 */
    reauthenticate(): ReturnType<AuthClientInstance['reauthenticate']> {
        return this.client.reauthenticate()
    }

    /** 创建自定义登录 Ticket（仅 Node.js 服务端；需客户端提供对应能力） */
    async createTicket(uid: string, options?: CreateTicketOptions): Promise<string> {
        const client: unknown = this.client
        if (typeof client !== 'object' || client === null) {
            throw new CloudBaseSdkError('AUTH_METHOD_NOT_SUPPORTED', 'auth', '认证客户端不可用，无法调用 createTicket')
        }
        const method: unknown = Reflect.get(client, 'createTicket')
        if (typeof method !== 'function') {
            throw new CloudBaseSdkError('AUTH_METHOD_NOT_SUPPORTED', 'auth', '当前认证客户端不支持 createTicket')
        }
        const result: unknown = await Reflect.apply(method, client, [uid, options])
        if (typeof result !== 'string') {
            throw new CloudBaseSdkError('AUTH_TICKET_INVALID', 'auth', 'createTicket 返回结果不是字符串')
        }
        return result
    }

    /** 绑定 OAuth 身份源 */
    linkIdentity(credentials: Parameters<AuthClientInstance['linkIdentity']>[0]): ReturnType<AuthClientInstance['linkIdentity']> {
        return this.client.linkIdentity(credentials)
    }

    /** 解绑身份源 */
    unlinkIdentity(identity: Parameters<AuthClientInstance['unlinkIdentity']>[0]): ReturnType<AuthClientInstance['unlinkIdentity']> {
        return this.client.unlinkIdentity(identity)
    }

    /** 读取当前用户的身份源列表 */
    getUserIdentities(): ReturnType<AuthClientInstance['getUserIdentities']> {
        return this.client.getUserIdentities()
    }

    /** 多因素认证子门面 */
    get mfa(): AuthClientInstance['mfa'] {
        return this.client.mfa
    }
}
