/**
 * CloudBase SDK 统一出口：内核、六模块完整门面与薄适配函数。
 * 复用约定：所有能力从本入口按命名导入，实例统一由 CloudBaseApp 创建与持有。
 * 关键约束：本文件仅聚合导出，不含初始化副作用；密钥一律经配置注入，禁止硬编码。
 * PostgreSQL 直连为 Node 专用，走独立入口 './modules/pg'，避免浏览器产物拉入 pg 驱动。
 * 定位见 README「架构决策：六模块完整门面」：六模块门面统一收口官方能力。
 */
export * from './core'
export * from './modules'
export * from './adapters'
export * from './types'
