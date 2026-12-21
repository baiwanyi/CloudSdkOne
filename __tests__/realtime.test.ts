/**
 * 实时推送模块测试：覆盖门面转发、同一 app 复用客户端与运行时导出完整性。
 * 复用约定：仅用桩 app 与桩 client 验证门面逻辑，不发起真实 WebSocket 连接。
 * 关键约束：registerRealtimeJs 与 5 个运行时枚举须为可取值导出，类型导出无法替代。
 */
import { describe, expect, it, vi } from 'vitest'
import { RealtimeService, postgresChangesFilter, registerRealtimeJs } from '../modules/realtime/index'
import {
    REALTIME_CHANNEL_STATES,
    REALTIME_LISTEN_TYPES,
    REALTIME_POSTGRES_CHANGES_LISTEN_EVENT,
    REALTIME_PRESENCE_LISTEN_EVENTS,
    REALTIME_SUBSCRIBE_STATES,
} from '../modules/realtime/index'

interface StubClient {
    channel: ReturnType<typeof vi.fn>
    getChannels: ReturnType<typeof vi.fn>
    removeChannel: ReturnType<typeof vi.fn>
    removeAllChannels: ReturnType<typeof vi.fn>
    setAuth: ReturnType<typeof vi.fn>
}

function createStub() {
    const client: StubClient = {
        channel: vi.fn((topic: string, params?: unknown) => ({ topic, params })),
        getChannels: vi.fn(() => ['c1']),
        removeChannel: vi.fn((channel: unknown) => channel),
        removeAllChannels: vi.fn(() => ['ok']),
        setAuth: vi.fn((token?: string | null) => token),
    }
    const realtime = vi.fn(() => client)
    const app = { raw: { realtime } }
    return { service: new RealtimeService(app as never), client, realtime }
}

describe('RealtimeService 门面转发', () => {
    it('client 每次取得同一 app 复用的官方客户端', () => {
        const { service, client, realtime } = createStub()
        expect(service.client).toBe(client)
        expect(service.client).toBe(client)
        expect(realtime).toHaveBeenCalledTimes(2)
    })

    it('channel 透传 topic 与 params 并取得官方频道', () => {
        const { service, client } = createStub()
        const params = { config: { broadcast: { ack: true } } }
        const channel = service.channel('room', params)
        expect(client.channel).toHaveBeenCalledWith('room', params)
        expect(channel).toEqual({ topic: 'room', params })
    })

    it('getChannels 返回官方频道列表', () => {
        const { service } = createStub()
        expect(service.getChannels()).toEqual(['c1'])
    })

    it('removeChannel 透传频道对象', () => {
        const { service, client } = createStub()
        const channel = { topic: 'room' }
        expect(service.removeChannel(channel as never)).toBe(channel)
        expect(client.removeChannel).toHaveBeenCalledWith(channel)
    })

    it('removeAllChannels 转发清理结果', () => {
        const { service } = createStub()
        expect(service.removeAllChannels()).toEqual(['ok'])
    })

    it('setAuth 透传 token（含 undefined 登出语义）', () => {
        const { service, client } = createStub()
        service.setAuth('jwt')
        service.setAuth(undefined)
        expect(client.setAuth).toHaveBeenNthCalledWith(1, 'jwt')
        expect(client.setAuth).toHaveBeenNthCalledWith(2, undefined)
    })
})

describe('运行时导出完整性', () => {
    it('registerRealtimeJs 为可调用的函数', () => {
        expect(typeof registerRealtimeJs).toBe('function')
    })

    it('postgresChangesFilter 为可调用的过滤器构造器', () => {
        expect(typeof postgresChangesFilter).toBe('function')
    })

    it('5 个运行时枚举/常量可取值，不被 type 导出吞掉', () => {
        expect(REALTIME_LISTEN_TYPES.BROADCAST).toBe('broadcast')
        expect(REALTIME_POSTGRES_CHANGES_LISTEN_EVENT.INSERT).toBe('INSERT')
        expect(REALTIME_PRESENCE_LISTEN_EVENTS.SYNC).toBe('sync')
        expect(REALTIME_SUBSCRIBE_STATES.SUBSCRIBED).toBe('SUBSCRIBED')
        expect(REALTIME_CHANNEL_STATES.joined).toBe('joined')
    })
})
