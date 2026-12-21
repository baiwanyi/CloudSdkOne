/**
 * AI 模块统一出口：门面服务与官方 AI 类型转出。
 * 复用约定：消费端通过 AIService 创建模型与 Bot，生成/流式方法沿用官方模型实例 API。
 * 关键约束：本 barrel 仅聚合导出，不触发 AI 初始化。
 */
export { AIService } from './service'
export type { AIInstance, ChatModelInstance, ImageModelInstance, BotInstance } from './service'
export type {
    AI,
    Bot,
    BaseChatModelInput,
    ChatModelMessage,
    ChatContentPart,
    ChatContentPartText,
    ChatContentPartImageUrl,
    FunctionTool,
    ModelTool,
    ModelToolFunction,
    ToolCall,
    Usage,
    ReqOptions,
    ImageGenerateInput,
    ImageEditInput,
    HunyuanGenerateImageInput,
    HunyuanARGenerateImageInput,
    HunyuanARGenerateImageOutput,
    DoGenerateOutput,
    DoStreamOutput,
    AsyncIterableReadableStream,
} from '@cloudbase/js-sdk/ai'
