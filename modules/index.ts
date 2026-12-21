/**
 * 官方 API 能力模块统一出口：认证、文档数据库、实时推送、关系型、云存储、AI 六模块门面。
 * 复用约定：六个模块统一提供完整门面，底层复用 @cloudbase/js-sdk 官方能力；
 * 需要框架口径适配时调用 sdk/adapters 的纯函数；pg 为 Node 专用独立入口不在此聚合。
 * 关键约束：本 barrel 不触发 SDK 初始化，只聚合类型与类。
 */
export * from './ai'
export * from './auth'
export * from './database'
export * from './rdb'
export * from './realtime'
export * from './storage'
