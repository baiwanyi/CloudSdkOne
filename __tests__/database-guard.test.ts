/**
 * 数据库校验工具测试：覆盖集合名、文档 ID、过滤器黑名单、写入保留字段、分页与投影校验。
 * 复用约定：全部为纯函数，非法输入统一抛 CloudBaseSdkError。
 * 关键约束：危险操作符（含 $accumulator/$merge/$out）必须被拒；_openid 全层禁止、_id 仅 add 顶层允许。
 */
import { describe, expect, it, vi } from 'vitest'
import {
    sanitizeLimit, sanitizeSkip, validateAggregateStructure, validateCollectionName,
    validateDocId, validateFilter, validateOrderBy, validateProjection, validateWriteData,
} from '../modules/database/guard'
import { CloudBaseSdkError } from '../core'

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({}),
        getCloudbaseContext: () => ({}),
    },
}))

describe('集合名与文档 ID', () => {
    it('集合名拒绝空值、下划线开头与非法字符', () => {
        expect(() => validateCollectionName('')).toThrow(CloudBaseSdkError)
        expect(() => validateCollectionName('_sys')).toThrow(CloudBaseSdkError)
        expect(() => validateCollectionName('bad name!')).toThrow(CloudBaseSdkError)
        expect(() => validateCollectionName('notes_v2')).not.toThrow()
    })

    it('文档 ID 放行合法数字与字符串，拒绝路径穿越', () => {
        expect(() => validateDocId(123)).not.toThrow()
        expect(() => validateDocId('user@example.com')).not.toThrow()
        expect(() => validateDocId(1.5)).toThrow(CloudBaseSdkError)
        expect(() => validateDocId('../etc')).toThrow(CloudBaseSdkError)
        expect(() => validateDocId('a\\b')).toThrow(CloudBaseSdkError)
    })
})

describe('过滤器与聚合结构', () => {
    it('拒绝危险操作符（含新增的 $accumulator/$merge/$out）', () => {
        for (const op of ['$where', '$expr', '$accumulator', '$merge', '$out']) {
            expect(() => validateFilter({ [op]: {} }), op).toThrow(CloudBaseSdkError)
        }
    })

    it('放行普通过滤条件与合法聚合阶段', () => {
        expect(() => validateFilter({ status: 'active', age: { $gt: 18 } })).not.toThrow()
        expect(() => validateAggregateStructure([{ $match: { a: 1 } }, { $group: { _id: '$a' } }])).not.toThrow()
    })

    it('拒绝超限嵌套深度', () => {
        let nested: Record<string, unknown> = { leaf: 1 }
        for (let i = 0; i < 12; i += 1) nested = { child: nested }
        expect(() => validateFilter(nested)).toThrow(CloudBaseSdkError)
    })
})

describe('写入载荷', () => {
    it('禁止 _openid，add 场景允许顶层 _id', () => {
        expect(() => validateWriteData({ title: 'x', _id: 'id' }, { allowId: true })).not.toThrow()
        expect(() => validateWriteData({ _openid: ' evil ' })).toThrow(CloudBaseSdkError)
        expect(() => validateWriteData({ _id: 'id' })).toThrow(CloudBaseSdkError)
    })

    it('嵌套层同样禁止保留字段', () => {
        expect(() => validateWriteData({ meta: { _openid: 'x' } })).toThrow(CloudBaseSdkError)
        expect(() => validateWriteData({ items: [{ _id: 'x' }] })).toThrow(CloudBaseSdkError)
    })
})

describe('分页、投影与排序', () => {
    it('limit 非正值抛错、非有限值回退、上限钳制', () => {
        expect(() => sanitizeLimit(0)).toThrow(CloudBaseSdkError)
        expect(sanitizeLimit(undefined)).toBe(100)
        expect(sanitizeLimit(9999)).toBe(1000)
    })

    it('skip 归一为非负整数', () => {
        expect(sanitizeSkip(-1)).toBe(0)
        expect(sanitizeSkip(5.9)).toBe(5)
    })

    it('投影与排序字段校验', () => {
        expect(() => validateProjection({ title: true, age: 1 })).not.toThrow()
        expect(() => validateProjection({ 'bad-field': true })).toThrow(CloudBaseSdkError)
        expect(() => validateOrderBy('createdAt')).not.toThrow()
        expect(() => validateOrderBy('bad field')).toThrow(CloudBaseSdkError)
    })
})
