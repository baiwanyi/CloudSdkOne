/**
 * 安全与重试增强测试：覆盖 IPv6 6to4/Teredo 内网判定、URL 白名单、错误脱敏与取消信号全周期。
 * 复用约定：全部为纯函数或受控异步编排，不发起真实网络请求。
 * 关键约束：验证修复后的取消能覆盖执行期与退避期，生产 .message 构造时即泛化，错误与业务码双向判失败。
 */
import { describe, expect, it, vi } from 'vitest'
import {
    CloudBaseSdkError, getSafeErrorMessage, sanitizeHeaders, sanitizeSecret,
    unwrapData, validateUrl, withRetry,
} from '../core'
import { isPrivateHost, isPrivateIpv6, parseIpv6 } from '../core/ip'
import { responseFailure } from '../core/response'

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({}),
        getCloudbaseContext: () => ({}),
    },
}))

describe('IPv6 内网判定', () => {
    it('6to4 内嵌内网 IPv4 被判为内网', () => {
        const groups = parseIpv6('2002:7f00:1::')
        expect(groups).not.toBeNull()
        expect(isPrivateIpv6(groups ?? [])).toBe(true)
        expect(isPrivateHost('[2002:7f00:1::]')).toBe(true)
    })

    it('6to4 内嵌公网 IPv4 不被误判', () => {
        const groups = parseIpv6('2002:0808:0808::')
        expect(isPrivateIpv6(groups ?? [])).toBe(false)
    })

    it('Teredo server IPv4 内嵌内网被判为内网', () => {
        expect(isPrivateHost('[2001:0:7f00:1::]')).toBe(true)
    })

    it('Teredo client IPv4 取反后为内网被判为内网', () => {
        // client IPv4 = 127.0.0.1 → 取反为 0x80ff:0xfffe，位于第 5、6 组
        const groups = parseIpv6('2001::4136:e378:80ff:fffe:0:0')
        expect(isPrivateIpv6(groups ?? [])).toBe(true)
    })

    it('Teredo 两端均为公网时不误判内网', () => {
        // server = 8.8.8.8 (0x0808:0x0808)，client = 9.9.9.9 → 取反 0xf6f6:0xf6f6
        const groups = parseIpv6('2001::0808:0808:f6f6:f6f6:0:0')
        expect(isPrivateIpv6(groups ?? [])).toBe(false)
    })

    it('保留的 IPv4 映射与 NAT64 仍正确判定', () => {
        expect(isPrivateHost('::ffff:127.0.0.1')).toBe(true)
        expect(isPrivateHost('64:ff9b::7f00:1')).toBe(true)
    })
})

describe('URL 与脱敏工具', () => {
    it('validateUrl 拒绝内网、userinfo 与非标准端口', () => {
        expect(() => validateUrl('http://127.0.0.1:8080')).toThrow(CloudBaseSdkError)
        expect(() => validateUrl('http://[2002:7f00:1::]/')).toThrow(CloudBaseSdkError)
        expect(() => validateUrl('http://user:pwd@example.com')).toThrow(CloudBaseSdkError)
        expect(() => validateUrl('https://example.com:8443')).toThrow(CloudBaseSdkError)
        expect(() => validateUrl('https://example.com/path')).not.toThrow()
    })

    it('sanitizeHeaders 掩码敏感头并保持数组形状', () => {
        const result = sanitizeHeaders({ Authorization: 'Bearer abc', 'X-API-Key': ['k1', 'k2'], Accept: 'application/json' })
        expect(result.Authorization).toBe('***REDACTED***')
        expect(result['X-API-Key']).toEqual(['***REDACTED***', '***REDACTED***'])
        expect(result.Accept).toBe('application/json')
    })

    it('sanitizeSecret 按长度脱敏', () => {
        expect(sanitizeSecret('short')).toBe('****')
        expect(sanitizeSecret('abcdefghijklmnopqrst')).toBe('abcd****qrst')
    })
})

describe('错误脱敏', () => {
    it('生产构造时 .message 即为泛化文案，cause 保留原文', () => {
        const cause = new Error('SQL 明细泄露')
        const error = new CloudBaseSdkError('DB_FAIL', 'database', '内部明细', { isProduction: true, cause })
        expect(error.message).toBe('服务器内部错误')
        expect(String(error)).toContain('服务器内部错误')
        expect(error.cause).toBe(cause)
    })

    it('getSafeErrorMessage 生产环境一律泛化', () => {
        expect(getSafeErrorMessage(new Error('secret detail'), true)).toBe('服务器内部错误')
        expect(getSafeErrorMessage(new Error('visible'), false)).toBe('visible')
    })
})

describe('响应双向判失败', () => {
    it('responseFailure 同时识别 error 与业务 code', () => {
        expect(responseFailure({ error: { code: 'E1', message: 'boom' } })?.code).toBe('E1')
        expect(responseFailure({ code: 'PERMISSION_DENIED', message: '拒绝' })?.code).toBe('PERMISSION_DENIED')
        expect(responseFailure({ data: [] })).toBeNull()
    })

    it('unwrapData 对 { data, code } 响应抛错而非返回空数据', () => {
        expect(() => unwrapData({ data: [], code: 'AUTH_FAILED' })).toThrow(CloudBaseSdkError)
        expect(unwrapData({ data: { ok: 1 } })).toEqual({ ok: 1 })
    })
})

describe('withRetry 取消与上限', () => {
    it('执行期 abort 能立即终止等待', async () => {
        const controller = new AbortController()
        const never = new Promise<string>(() => undefined)
        const pending = withRetry(() => never, { signal: controller.signal })
        controller.abort('执行期取消')
        await expect(pending).rejects.toBeInstanceOf(CloudBaseSdkError)
    })

    it('退避等待期 abort 能立即终止', async () => {
        const controller = new AbortController()
        let attempts = 0
        const pending = withRetry(async () => {
            attempts += 1
            throw new Error('ETIMEDOUT')
        }, { initialDelayMs: 5000, maxDelayMs: 5000, signal: controller.signal })
        setTimeout(() => controller.abort('退避期取消'), 10)
        const started = Date.now()
        await expect(pending).rejects.toBeInstanceOf(CloudBaseSdkError)
        expect(Date.now() - started).toBeLessThan(1000)
        expect(attempts).toBe(1)
    })

    it('maxRetries 被硬上限钳制为 10', async () => {
        let attempts = 0
        const timeout = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })
        await expect(withRetry(async () => {
            attempts += 1
            throw timeout
        }, { maxRetries: 1_000_000, initialDelayMs: 1, maxDelayMs: 1 })).rejects.toBeInstanceOf(CloudBaseSdkError)
        expect(attempts).toBe(11)
    })

    it('shouldRetry 自身抛错时不绕过统一错误归一', async () => {
        let attempts = 0
        await expect(withRetry(async () => {
            attempts += 1
            throw new Error('boom')
        }, { shouldRetry: () => { throw new Error('判定器异常') } })).rejects.toBeInstanceOf(CloudBaseSdkError)
        expect(attempts).toBe(1)
    })
})
