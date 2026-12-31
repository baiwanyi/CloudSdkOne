/**
 * 认证模块统一出口：V4 GoTrue 门面与 V3 CloudBase Auth 门面，及官方类型转出。
 * 复用约定：消费端按 authMode 选择对应门面，类型直接复用官方定义不自建副本。
 * 关键约束：本 barrel 仅聚合导出，不触发认证初始化。
 */
import type { Auth as CloudbaseAuth } from '@cloudbase/js-sdk/auth'

export { AuthService } from './service'
export type { AuthClientInstance } from './service'
export { CloudbaseAuthService } from './cloudbase-service'
export type { CloudbaseAuthClient } from './cloudbase-service'

/** signInWithOtp 返回的验证码校验闭包 */
export type V3VerifyOtpCallback = NonNullable<Awaited<ReturnType<CloudbaseAuth['signInWithOtp']>>['data']['verifyOtp']>
/** 验证码校验闭包入参 */
export type V3VerifyOtpCallbackParams = Parameters<V3VerifyOtpCallback>[0]
/** reauthenticate 返回的改密闭包 */
export type V3UpdatePasswordCallback = NonNullable<Awaited<ReturnType<CloudbaseAuth['reauthenticate']>>['data']['updateUser']>
/** 改密闭包入参 */
export type V3UpdateUserAttributes = Parameters<V3UpdatePasswordCallback>[0]
/** 注册入参 */
export type V3SignUpCredentials = Parameters<CloudbaseAuth['signUp']>[0]
/** 注册响应（可能携带 session 或 verifyOtp 闭包） */
export type V3SignUpResponse = Awaited<ReturnType<CloudbaseAuth['signUp']>>
export type {
    AuthResponse as V3AuthResponse,
    AuthOtpResponse as V3AuthOtpResponse,
    ReauthenticateRes as V3ReauthenticateRes,
    ResetPasswordForEmailRes as V3ResetPasswordForEmailRes,
    SignInRes as V3SignInRes,
    UserResponse as V3UserResponse,
    SignInWithPasswordCredentials as V3SignInWithPasswordCredentials,
    SignInWithPasswordlessCredentials as V3SignInWithPasswordlessCredentials,
    SignInWithOAuthCredentials as V3SignInWithOAuthCredentials,
    OAuthResponse as V3OAuthResponse,
    VerifyOtpParams as V3VerifyOtpParams,
    UserAttributes as V3UserAttributes,
    OnAuthStateChangeCallback as V3OnAuthStateChangeCallback,
    AuthError as V3AuthError,
    AuthErrorCategory as V3AuthErrorCategory,
    AuthErrorCode as V3AuthErrorCode,
} from '@cloudbase/js-sdk/auth'
export type {
    AuthChangeEvent,
    AuthResponse,
    AuthTokenResponse,
    AuthTokenResponsePassword,
    AuthOtpResponse,
    OAuthResponse,
    SignInAnonymouslyCredentials,
    SignUpWithPasswordCredentials,
    SignInWithPasswordCredentials,
    SignInWithPasswordlessCredentials,
    SignInWithOAuthCredentials,
    SignInWithIdTokenCredentials,
    SignInWithCustomTicketCredentials,
    SignInWithOpenIdCredentials,
    SignInWithPhoneAuthCredentials,
    SignInWithProviderUriCredentials,
    ExchangeTicketForSessionOptions,
    ProviderUriResponse,
    SignInWithSSO,
    SSOResponse,
    VerifyOtpParams,
    ResendParams,
    Session,
    User,
    UserAttributes,
    UserIdentity,
    AuthError,
    GoTrueMFAApi,
    MFAEnrollParams,
    AuthMFAEnrollResponse,
    AuthMFAGetAuthenticatorAssuranceLevelResponse,
} from '@cloudbase/js-sdk/auth-js'
