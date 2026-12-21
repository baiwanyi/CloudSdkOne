/**
 * PG 错误归一与 SQL 安全测试：覆盖 SQLSTATE 映射、生产脱敏、标识符注入拒绝与嵌入深度上限。
 * 复用约定：全部为纯函数，不创建连接池或发起数据库请求。
 * 关键约束：错误码稳定分类、生产消息泛化；非法标识符被拒；parseSelect 拒绝超深嵌入。
 */
import { describe, expect, it, vi } from 'vitest'
import {
    PG_ERROR_CODES, PgSdkError, createConfigError, escapeIdentifier, getPgErrorMessage,
    isRetryablePgError, isUniqueViolation, parseSelect, raw, sql,
} from '../modules/pg'

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({}),
        getCloudbaseContext: () => ({}),
    },
}))

describe('PgSdkError 归一与分类', () => {
    it('SQLSTATE 映射为稳定错误码与分类', () => {
        const unique = PgSdkError.from({ code: '23505', message: 'duplicate key' })
        expect(unique.code).toBe(PG_ERROR_CODES.UNIQUE_VIOLATION)
        expect(isUniqueViolation(unique)).toBe(true)

        const serialization = PgSdkError.from({ code: '40001', message: 'could not serialize' })
        expect(isRetryablePgError(serialization)).toBe(true)
        expect(isRetryablePgError(unique)).toBe(false)
    })

    it('生产构造时 .message 泛化且 cause 不保留', () => {
        const error = PgSdkError.from({ code: '23505', message: 'duplicate key value violates' }, { isProduction: true })
        expect(error.message).toBe(getPgErrorMessage(error.code))
        expect(error.cause).toBeUndefined()
    })

    it('配置错误工厂返回 PgSdkError', () => {
        expect(createConfigError('bad config')).toBeInstanceOf(PgSdkError)
        expect(createConfigError('bad config').code).toBe(PG_ERROR_CODES.CONFIG_INVALID)
    })

    it('网络系统错误归一为 connection 类', () => {
        const error = PgSdkError.from({ code: 'ECONNRESET', message: 'reset' })
        expect(error.code).toBe(PG_ERROR_CODES.CONNECTION_LOST)
    })
})

describe('SQL 标识符与片段安全', () => {
    it('合法标识符被正确加引号', () => {
        expect(escapeIdentifier('articles')).toBe('"articles"')
        expect(escapeIdentifier('public.users')).toBe('"public"."users"')
    })

    it('注入型标识符被拒绝', () => {
        expect(() => escapeIdentifier('a"b')).toThrow()
        expect(() => escapeIdentifier('a;b')).toThrow()
        expect(() => escapeIdentifier('a b')).toThrow()
    })

    it('sql 模板值走参数绑定，raw 逃生舱保留原样', () => {
        const fragment = sql`SELECT * FROM t WHERE id = ${42}`
        expect(fragment.text).toContain('$1')
        expect(fragment.values).toContain(42)
        expect(raw('CURRENT_TIMESTAMP').text).toBe('CURRENT_TIMESTAMP')
    })
})

describe('嵌入深度上限', () => {
    it('拒绝超过 10 层的嵌入表达式', () => {
        let expr = 'id'
        for (let i = 0; i < 11; i += 1) expr = `rel${i}(${expr})`
        expect(() => parseSelect(expr)).toThrow(/深度超过上限/)
    })

    it('放行合理深度的嵌入表达式', () => {
        expect(() => parseSelect('a(b(c(id)))')).not.toThrow()
    })
})
