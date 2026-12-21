/**
 * 认证模块统一出口：完整门面服务与官方 GoTrue 类型转出。
 * 复用约定：消费端统一通过 AuthService 访问认证能力，类型直接复用官方定义不自建副本。
 * 关键约束：本 barrel 仅聚合导出，不触发认证初始化。
 */
export { AuthService } from './service'
export type { AuthClientInstance } from './service'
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
