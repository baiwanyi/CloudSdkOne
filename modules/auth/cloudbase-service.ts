/**
 * CloudBase Auth（v3）认证门面：在 authMode: 'cloudbase' 下复用官方 Auth 实例。
 * 复用约定：方法签名由官方 Auth 类型推导，不自建类型副本；实例由 CloudBaseApp 统一持有。
 * 关键约束：先用类型守卫确认实例为 v3 Auth，避免把 GoTrue 客户端误当 v3 使用；
 * OTP 校验与改密按官方回调闭包约定，不在门面内缓存验证码或消息 ID。
 */
import type { Auth } from '@cloudbase/js-sdk/auth'
import { CloudBaseSdkError, isRecord } from '../../core'
import type { CloudBaseApp } from '../../core'

/** 官方 v3 Auth 客户端类型 */
export type CloudbaseAuthClient = Auth

/** 判定底层实例为 v3 Auth：用 v3 独有方法区分 GoTrue 客户端 */
function isCloudbaseAuth(value: unknown): value is CloudbaseAuthClient {
    return isRecord(value)
        && typeof value['getVerification'] === 'function'
        && typeof value['signInWithOtp'] === 'function'
        && typeof value['reauthenticate'] === 'function'
        && typeof value['getSession'] === 'function'
}

/** v3 认证服务门面：只做实例收口与类型收窄，方法参数与返回沿用官方定义 */
export class CloudbaseAuthService {
    private readonly app: CloudBaseApp

    constructor(app: CloudBaseApp) {
        this.app = app
    }

    /** 取得官方 v3 Auth 实例 */
    get client(): CloudbaseAuthClient {
        const auth: unknown = this.app.getAuth()
        if (!isCloudbaseAuth(auth)) {
            throw new CloudBaseSdkError('AUTH_UNAVAILABLE', 'auth', '当前认证客户端不是 CloudBase Auth，请检查 authMode 是否为 cloudbase')
        }
        return auth
    }

    signInWithPassword(credentials: Parameters<CloudbaseAuthClient['signInWithPassword']>[0]): ReturnType<CloudbaseAuthClient['signInWithPassword']> {
        return this.client.signInWithPassword(credentials)
    }

    signUp(credentials: Parameters<CloudbaseAuthClient['signUp']>[0]): ReturnType<CloudbaseAuthClient['signUp']> {
        return this.client.signUp(credentials)
    }

    signInWithOtp(credentials: Parameters<CloudbaseAuthClient['signInWithOtp']>[0]): ReturnType<CloudbaseAuthClient['signInWithOtp']> {
        return this.client.signInWithOtp(credentials)
    }

    signInWithOAuth(credentials: Parameters<CloudbaseAuthClient['signInWithOAuth']>[0]): ReturnType<CloudbaseAuthClient['signInWithOAuth']> {
        return this.client.signInWithOAuth(credentials)
    }

    getSession(): ReturnType<CloudbaseAuthClient['getSession']> {
        return this.client.getSession()
    }

    signOut(params?: Parameters<CloudbaseAuthClient['signOut']>[0]): ReturnType<CloudbaseAuthClient['signOut']> {
        return this.client.signOut(params)
    }

    onAuthStateChange(callback: Parameters<CloudbaseAuthClient['onAuthStateChange']>[0]): ReturnType<CloudbaseAuthClient['onAuthStateChange']> {
        return this.client.onAuthStateChange(callback)
    }

    verifyOtp(params: Parameters<CloudbaseAuthClient['verifyOtp']>[0]): ReturnType<CloudbaseAuthClient['verifyOtp']> {
        return this.client.verifyOtp(params)
    }

    reauthenticate(): ReturnType<CloudbaseAuthClient['reauthenticate']> {
        return this.client.reauthenticate()
    }

    resetPasswordForEmail(email: string, options?: Parameters<CloudbaseAuthClient['resetPasswordForEmail']>[1]): ReturnType<CloudbaseAuthClient['resetPasswordForEmail']> {
        return this.client.resetPasswordForEmail(email, options)
    }

    updateUser(params: Parameters<CloudbaseAuthClient['updateUser']>[0]): ReturnType<CloudbaseAuthClient['updateUser']> {
        return this.client.updateUser(params)
    }
}
