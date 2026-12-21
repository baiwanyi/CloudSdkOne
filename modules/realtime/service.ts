/**
 * 实时推送服务门面：收口官方 app.realtime() 客户端的创建与频道生命周期。
 * 复用约定：Broadcast/Presence/Postgres CDC 的订阅与收发直接使用官方 RealtimeChannel API；
 * 门面只负责取得客户端、建频道、订阅状态与连接清理，不改变官方事件载荷语义。
 * 关键约束：同一 app 复用同一 Realtime 客户端；频道用完必须 unsubscribe/removeChannel 释放连接。
 */
import { postgresChangesFilter } from '@cloudbase/js-sdk/realtime-js'
import type { CloudBaseApp } from '../../core'
import type { RealtimeClient, RealtimeChannel, RealtimeChannelOptions } from '@cloudbase/js-sdk/realtime-js'

/** 官方实时频道类型 */
export type { RealtimeChannel, RealtimeChannelOptions }

/** Postgres 变更过滤构造器（官方） */
export { postgresChangesFilter }

/**
 * 实时推送服务门面。
 * channel 返回官方 RealtimeChannel，其 on/send/httpSend/subscribe/unsubscribe/track/presenceState
 * 均为官方完整 API，消费端按官方文档使用即可。
 */
export class RealtimeService {
    private readonly app: CloudBaseApp

    constructor(app: CloudBaseApp) {
        this.app = app
    }

    /** 取得底层官方 Realtime 客户端（同一 app 复用同一实例） */
    get client(): RealtimeClient {
        return this.app.raw.realtime()
    }

    /** 创建或取得频道 */
    channel(topic: string, params?: RealtimeChannelOptions): RealtimeChannel {
        return this.client.channel(topic, params)
    }

    /** 列出当前客户端上的频道 */
    getChannels(): RealtimeChannel[] {
        return this.client.getChannels()
    }

    /** 移除单个频道 */
    removeChannel(channel: RealtimeChannel): ReturnType<RealtimeClient['removeChannel']> {
        return this.client.removeChannel(channel)
    }

    /** 移除全部频道并断开连接 */
    removeAllChannels(): ReturnType<RealtimeClient['removeAllChannels']> {
        return this.client.removeAllChannels()
    }

    /** 同步认证状态（登录/刷新传入 token，登出传 undefined） */
    setAuth(token?: string | null): ReturnType<RealtimeClient['setAuth']> {
        return this.client.setAuth(token)
    }
}
