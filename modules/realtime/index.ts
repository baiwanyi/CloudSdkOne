/**
 * 实时推送模块统一出口：门面服务与官方 Realtime 类型转出。
 * 复用约定：消费端通过 RealtimeService 取得频道，订阅/收发沿用官方 RealtimeChannel API。
 * 关键约束：本 barrel 仅聚合导出，不触发 Realtime 连接初始化。
 */
export { RealtimeService, postgresChangesFilter } from './service'
export type { RealtimeChannel, RealtimeChannelOptions } from './service'
export type {
    RealtimeClient,
    RealtimeClientOptions,
    RealtimeMessage,
    RealtimeRemoveChannelResponse,
    RealtimePresenceState,
    RealtimePresenceJoinPayload,
    RealtimePresenceLeavePayload,
    RealtimePostgresChangesPayload,
    RealtimePostgresInsertPayload,
    RealtimePostgresUpdatePayload,
    RealtimePostgresDeletePayload,
    RealtimePostgresChangesFilter,
    RealtimePostgresChangesFilterOperator,
    RealtimePostgresFilterBuilder,
    RealtimeSystemPayload,
    RealtimeChannelSendResponse,
    REALTIME_LISTEN_TYPES,
    REALTIME_POSTGRES_CHANGES_LISTEN_EVENT,
    REALTIME_PRESENCE_LISTEN_EVENTS,
    REALTIME_SUBSCRIBE_STATES,
    REALTIME_CHANNEL_STATES,
} from '@cloudbase/js-sdk/realtime-js'
