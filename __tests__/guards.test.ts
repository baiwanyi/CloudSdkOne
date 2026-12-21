/**
 * 类型守卫测试：覆盖未知值到记录、字段与数组的安全收窄路径。
 * 复用约定：只验证 core/guards 的纯函数，断言失败读取一律走 fallback 的契约。
 * 关键约束：数组与 Date/Map/Set/Promise 不得被误判为普通记录。
 */
import { describe, expect, it } from 'vitest'
import { isFunction, isRecord, readDataArray, readNumber, readRecordArray, readString, toRecord } from '../core/guards'

describe('isRecord', () => {
    it('接受普通对象并排除数组与专用对象', () => {
        expect(isRecord({ a: 1 })).toBe(true)
        expect(isRecord([])).toBe(false)
        expect(isRecord(null)).toBe(false)
        expect(isRecord(new Date())).toBe(false)
        expect(isRecord(new Map())).toBe(false)
        expect(isRecord(new Set())).toBe(false)
        expect(isRecord(Promise.resolve())).toBe(false)
    })

    it('isFunction 与 toRecord 按类型收窄', () => {
        expect(isFunction(() => undefined)).toBe(true)
        expect(isFunction('fn')).toBe(false)
        expect(toRecord({ a: 1 })).toEqual({ a: 1 })
        expect(toRecord(42)).toEqual({})
    })
})

describe('字段读取', () => {
    it('读取合法字符串与有限数值', () => {
        expect(readString({ name: 'a' }, 'name')).toBe('a')
        expect(readNumber({ count: 3 }, 'count')).toBe(3)
    })

    it('类型不匹配或缺失时返回 fallback', () => {
        expect(readString({ name: 1 }, 'name', 'fallback')).toBe('fallback')
        expect(readNumber({ count: Number.POSITIVE_INFINITY }, 'count', 0)).toBe(0)
        expect(readString(null, 'name')).toBeUndefined()
    })

    it('数据数组逐项过滤非记录元素', () => {
        expect(readRecordArray({ data: [{ id: 1 }, 'bad', null] })).toEqual([{ id: 1 }])
        expect(readDataArray([{ id: 2 }, 3])).toEqual([{ id: 2 }])
        expect(readDataArray({ data: 'bad' })).toEqual([])
    })
})
