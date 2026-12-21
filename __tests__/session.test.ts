/**
 * 会话适配测试：覆盖官方 snake_case 与框架 camelCase 的双向转换、字段保留与非法输入。
 * 复用约定：仅验证 adapters/session 的纯函数，不引入 SDK 初始化或网络调用。
 * 关键约束：反向转换必须包含 expires_in，避免官方 setSession 丢失有效期。
 */
import { describe, expect, it, vi } from 'vitest'
import { adaptSession, toOfficialSession } from '../adapters/session'

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({}),
        getCloudbaseContext: () => ({}),
    },
}))

describe('adaptSession', () => {
    it('把官方字段补出 camelCase 别名并保留原字段', () => {
        const result = adaptSession({ access_token: 'at', refresh_token: 'rt', expires_in: 3600, scope: 'read' })
        expect(result).toEqual({
            access_token: 'at',
            refresh_token: 'rt',
            expires_in: 3600,
            scope: 'read',
            accessToken: 'at',
            refreshToken: 'rt',
            expiresIn: 3600,
        })
    })

    it('兼容已经是 camelCase 的输入', () => {
        expect(adaptSession({ accessToken: 'at', expiresIn: 10 })).toEqual({ accessToken: 'at', expiresIn: 10 })
    })

    it('非记录输入返回空对象', () => {
        expect(adaptSession(null)).toEqual({})
        expect(adaptSession(['at'])).toEqual({})
    })

    it('字段类型不匹配时不补别名', () => {
        expect(adaptSession({ access_token: 123, expires_in: '3600' })).toEqual({
            access_token: 123,
            expires_in: '3600',
        })
    })
})

describe('toOfficialSession', () => {
    it('把框架字段转回官方 snake_case，包含 expires_in', () => {
        const result = toOfficialSession({ accessToken: 'at', refreshToken: 'rt', expiresIn: 3600, custom: 1 })
        expect(result).toEqual({
            accessToken: 'at',
            refreshToken: 'rt',
            expiresIn: 3600,
            custom: 1,
            access_token: 'at',
            refresh_token: 'rt',
            expires_in: 3600,
        })
    })

    it('与 adaptSession 往返后保留令牌与有效期', () => {
        const session = { access_token: 'at', refresh_token: 'rt', expires_in: 7200 }
        expect(toOfficialSession(adaptSession(session))).toMatchObject(session)
    })

    it('非记录输入返回空对象', () => {
        expect(toOfficialSession('at')).toEqual({})
    })
})
