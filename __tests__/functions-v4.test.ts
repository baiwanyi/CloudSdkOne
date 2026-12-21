/**
 * 云函数 V4 对齐测试：覆盖响应四字段归一、选项白名单过滤与 callFunctionV4 的 Result 包装。
 * 复用约定：纯函数直接验证；callFunctionV4 通过 vi.mock 注入官方 app 桩，不触发真实网络调用。
 * 关键约束：含 result 即判成功（即使同带 code），缺失 result 时以 code/message 标记失败；
 * callback 等本地选项不得进入官方 callFunction 入参，但须作为第二参数原样透传。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeFunctionResponse, sanitizeFunctionOptions } from '../adapters/functions'
import { CloudBaseApp, CloudBaseSdkError } from '../core'

const callFunctionMock = vi.fn<(options: unknown, callback?: unknown) => Promise<unknown>>()

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({
            callFunction: callFunctionMock,
        }),
        getCloudbaseContext: () => ({}),
    },
}))

beforeEach(async () => {
    await CloudBaseApp.clearAll()
    callFunctionMock.mockReset()
})

function createApp(): CloudBaseApp {
    return CloudBaseApp.getInstance({ env: 'functions-v4-env' })
}

describe('V4 云函数响应归一', () => {
    it('带 result 即判成功，忽略同时出现的 code/message', () => {
        const normalized = normalizeFunctionResponse({
            requestId: 'req-1',
            result: { ok: true },
            code: 'IGNORED',
            message: 'ignored',
        })
        expect(normalized).toEqual({ requestId: 'req-1', result: { ok: true }, code: null, message: null })
    })

    it('缺失 result 且带 code/message 判为失败', () => {
        const normalized = normalizeFunctionResponse({
            requestId: 'req-2',
            code: 'FUNCTION_FAILED',
            message: '执行失败',
        })
        expect(normalized).toEqual({
            requestId: 'req-2',
            result: null,
            code: 'FUNCTION_FAILED',
            message: '执行失败',
        })
    })

    it('缺失 result 且无任何错误字段时回退默认失败码', () => {
        const normalized = normalizeFunctionResponse({})
        expect(normalized).toEqual({ requestId: '', result: null, code: 'FUNCTION_FAILED', message: null })
    })

    it('2xx 成功但 result 为 null 时仍判成功（hasResult 标记）', () => {
        const normalized = normalizeFunctionResponse({
            requestId: 'req-null',
            result: null,
            hasResult: true,
        })
        expect(normalized).toEqual({ requestId: 'req-null', result: null, code: null, message: null })
    })

    it('2xx 成功但 result 为 undefined 时仍判成功', () => {
        const normalized = normalizeFunctionResponse({
            requestId: 'req-undef',
            result: undefined,
            hasResult: true,
        })
        expect(normalized).toEqual({ requestId: 'req-undef', result: null, code: null, message: null })
    })

    it('失败分支显式 hasResult=false 时即使带 result 也判失败', () => {
        const normalized = normalizeFunctionResponse({
            requestId: 'req-fail',
            result: { stale: true },
            code: 'FUNCTION_FAILED',
            message: '失败',
            hasResult: false,
        })
        expect(normalized).toEqual({
            requestId: 'req-fail',
            result: null,
            code: 'FUNCTION_FAILED',
            message: '失败',
        })
    })
})

describe('V4 云函数选项白名单', () => {
    it('透传函数型云托管字段，过滤本地选项', () => {
        const result = sanitizeFunctionOptions({
            name: 'cloudrun-fn',
            data: { a: 1 },
            type: 'cloudrun',
            method: 'POST',
            path: '/abc',
            header: { 'X-Test': '1' },
            parse: true,
            callback: () => undefined,
            retry: true,
        })
        expect(result).toEqual({
            name: 'cloudrun-fn',
            data: { a: 1 },
            type: 'cloudrun',
            method: 'POST',
            path: '/abc',
            header: { 'X-Test': '1' },
            parse: true,
        })
    })
})

describe('callFunctionV4 的 Result 包装', () => {
    it('成功时返回 data 与 null error，并保留 hasResult 标记', async () => {
        callFunctionMock.mockResolvedValue({ requestId: 'req-1', result: { n: 1 } })

        const result = await createApp().callFunctionV4<{ n: number }>({ name: 'fn', data: { a: 1 } })

        expect(result.error).toBeNull()
        expect(result.data).toEqual({
            requestId: 'req-1',
            result: { n: 1 },
            code: undefined,
            message: undefined,
            hasResult: true,
        })
        expect(callFunctionMock).toHaveBeenCalledWith({ name: 'fn', data: { a: 1 } }, undefined)
    })

    it('result 为 null 的 2xx 成功仍走 data 分支', async () => {
        callFunctionMock.mockResolvedValue({ requestId: 'req-null', result: null })

        const result = await createApp().callFunctionV4({ name: 'fn' })

        expect(result.error).toBeNull()
        expect(result.data?.hasResult).toBe(true)
        expect(result.data?.result).toBeNull()
    })

    it('业务失败返回 data=null 且 error 携带 code/message/requestId', async () => {
        callFunctionMock.mockResolvedValue({ requestId: 'req-2', code: 'FUNCTION_FAILED', message: '执行失败' })

        const result = await createApp().callFunctionV4({ name: 'fn' })

        expect(result.data).toBeNull()
        expect(CloudBaseSdkError.is(result.error)).toBe(true)
        if (!CloudBaseSdkError.is(result.error)) throw new Error('期望失败分支为 CloudBaseSdkError')
        expect(result.error.code).toBe('FUNCTION_FAILED')
        expect(result.error.message).toBe('执行失败')
        expect(result.error.requestId).toBe('req-2')
    })

    it('官方抛错（throw 模式）收口为失败分支而非向外抛出', async () => {
        callFunctionMock.mockRejectedValue(new Error('上游异常'))

        const result = await createApp().callFunctionV4({ name: 'fn' })

        expect(result.data).toBeNull()
        expect(CloudBaseSdkError.is(result.error)).toBe(true)
        if (!CloudBaseSdkError.is(result.error)) throw new Error('期望失败分支为 CloudBaseSdkError')
        expect(result.error.message).toBe('上游异常')
    })

    it('函数名非法时返回失败分支，不调用官方', async () => {
        const result = await createApp().callFunctionV4({ data: { a: 1 } })

        expect(result.data).toBeNull()
        expect(CloudBaseSdkError.is(result.error)).toBe(true)
        if (!CloudBaseSdkError.is(result.error)) throw new Error('期望失败分支为 CloudBaseSdkError')
        expect(result.error.code).toBe('FUNCTION_NAME_INVALID')
        expect(callFunctionMock).not.toHaveBeenCalled()
    })
})

describe('callFunctionV4 的 callback 透传', () => {
    it('第二参数原样转发给官方，且 callback 不进入选项对象', async () => {
        callFunctionMock.mockResolvedValue({ requestId: 'req-cb', result: 'ok' })
        const callback = vi.fn<(err: Error | null, res: unknown) => void>()

        const result = await createApp().callFunctionV4(
            { name: 'fn', callback: () => undefined, data: { a: 1 } },
            callback,
        )

        expect(result.error).toBeNull()
        expect(callFunctionMock).toHaveBeenCalledTimes(1)
        expect(callFunctionMock).toHaveBeenCalledWith({ name: 'fn', data: { a: 1 } }, callback)
    })
})
