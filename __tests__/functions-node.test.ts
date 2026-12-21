/**
 * Node 端云函数工具测试：覆盖 parseContext 的 V4 字段解析、环境兼容与异常降级，
 * 以及 sendTemplateNotification 的参数透传。
 * 复用约定：通过 vi.mock 注入可控的官方 app 桩，不触发真实 SDK 初始化或网络调用。
 * 关键约束：parseContext 在官方抛错、返回非对象或未初始化时须返回 {}，不得透传异常；
 * environment 对象须序列化后再交给官方，避免 INVALID_CONTEXT。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CloudBaseApp } from '../core'

const parseContextMock = vi.fn<(context: unknown) => unknown>()
const sendTemplateNotificationMock = vi.fn<(params: unknown, opts?: unknown) => Promise<unknown>>()

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({
            parseContext: parseContextMock,
            sendTemplateNotification: sendTemplateNotificationMock,
        }),
        getCloudbaseContext: () => ({}),
    },
}))

beforeEach(async () => {
    await CloudBaseApp.clearAll()
    parseContextMock.mockReset()
    sendTemplateNotificationMock.mockReset()
})

function createApp(): CloudBaseApp {
    return CloudBaseApp.getInstance({ env: 'node-tools-env' })
}

describe('Node 端 parseContext', () => {
    it('透传 V4 七个字段并原样返回官方解析结果', () => {
        const parsed = {
            memory_limit_in_mb: 1024,
            time_limit_in_ms: 60000,
            request_id: 'req-1',
            environ: { CUSTOM: 'value' },
            function_version: 'v1',
            function_name: 'health',
            namespace: 'ns',
        }
        parseContextMock.mockReturnValue(parsed)

        const result = createApp().parseContext({
            memory_limit_in_mb: 1024,
            time_limit_in_ms: 60000,
            request_id: 'req-1',
            function_version: 'v1',
            function_name: 'health',
            namespace: 'ns',
        })

        expect(result).toEqual(parsed)
        expect(parseContextMock).toHaveBeenCalledTimes(1)
    })

    it('environment 为对象时序列化为 JSON 字符串再交给官方', () => {
        parseContextMock.mockReturnValue({ request_id: 'req-2' })

        createApp().parseContext({
            request_id: 'req-2',
            environment: { WX_OPENID: 'openid-1', nested: { a: 1 } },
        })

        const passed = parseContextMock.mock.calls[0]?.[0]
        expect(passed).toMatchObject({ environment: '{"WX_OPENID":"openid-1","nested":{"a":1}}' })
    })

    it('environment 已是字符串时原样透传', () => {
        parseContextMock.mockReturnValue({ request_id: 'req-3' })

        createApp().parseContext({ request_id: 'req-3', environment: '{"WX_OPENID":"x"}' })

        expect(parseContextMock.mock.calls[0]?.[0]).toMatchObject({ environment: '{"WX_OPENID":"x"}' })
    })

    it('官方抛 INVALID_CONTEXT 时返回空对象而非透传异常', () => {
        parseContextMock.mockImplementation(() => {
            throw new Error('INVALID_CONTEXT')
        })

        expect(createApp().parseContext({ request_id: 'req-4' })).toEqual({})
    })

    it('官方返回非对象时返回空对象', () => {
        parseContextMock.mockReturnValue('not-an-object')

        expect(createApp().parseContext({ request_id: 'req-5' })).toEqual({})
    })

    it('无有效上下文字段时不调用官方并返回空对象', () => {
        expect(createApp().parseContext({ extra: 'ignored' })).toEqual({})
        expect(parseContextMock).not.toHaveBeenCalled()
    })
})

describe('Node 端 sendTemplateNotification', () => {
    it('原样透传 params 与 opts 并返回官方结果', async () => {
        const officialResult = { result: { sent: true }, requestId: 'req-notify' }
        sendTemplateNotificationMock.mockResolvedValue(officialResult)
        const params = { notifyId: 'notify-1', data: { orderId: 'ORD-001' }, url: 'https://example.com/order' }
        const opts = { timeout: 5000 }

        const result = await createApp().sendTemplateNotification(params, opts)

        expect(result).toEqual(officialResult)
        expect(sendTemplateNotificationMock).toHaveBeenCalledTimes(1)
        expect(sendTemplateNotificationMock).toHaveBeenCalledWith(params, opts)
    })

    it('opts 缺省时以 undefined 透传且不丢参数', async () => {
        sendTemplateNotificationMock.mockResolvedValue({ result: null, requestId: 'req-notify-2' })
        const params = { notifyId: 'notify-2' }

        await createApp().sendTemplateNotification(params)

        expect(sendTemplateNotificationMock).toHaveBeenCalledWith(params, undefined)
    })
})
