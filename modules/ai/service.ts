/**
 * AI 能力服务门面：收口官方 app.ai() 的模型创建、函数工具注册与 Bot 交互入口。
 * 复用约定：generateText/streamText/generateImage 直接使用官方模型实例方法，返回官方结构与流；
 * 门面只负责取得并缓存 AI 实例、创建模型与暴露 Bot，不重复实现生成逻辑。
 * 关键约束：缓存同一 AI 实例使 registerFunctionTool/registerModel 对后续 createModel 生效；
 * createModel 参数为模型组名（官方示例为 cloudbase），模型 ID 在 generateText 的 model 字段指定；
 * 图片生成仅限服务端（Node.js）环境，消费端须自行保证运行环境。
 */
import type { CloudBaseApp } from '../../core'
import type { AI, Bot } from '@cloudbase/js-sdk/ai'

/** 官方 AI 实例类型 */
export type AIInstance = AI
/** 官方对话模型类型（从 createModel 返回值推导） */
export type ChatModelInstance = ReturnType<AIInstance['createModel']>
/** 官方图像模型类型（从 createImageModel 返回值推导） */
export type ImageModelInstance = ReturnType<AIInstance['createImageModel']>
/** 官方 Bot 类型 */
export type BotInstance = Bot

/**
 * AI 服务门面。
 * 返回的模型实例与 Bot 均为官方对象，其 generateText/streamText/generateImage/sendMessage 等
 * 方法按官方文档使用即可。
 */
export class AIService {
    private readonly app: CloudBaseApp
    private aiInstance: AIInstance | null = null

    constructor(app: CloudBaseApp) {
        this.app = app
    }

    /** 取得底层官方 AI 实例（缓存同一实例，保证注册的工具/自定义模型对后续 createModel 生效） */
    get client(): AIInstance {
        if (this.aiInstance === null) {
            this.aiInstance = this.app.raw.ai()
        }
        return this.aiInstance
    }

    /** 创建对话模型：model 为模型组名（官方文档示例为 "cloudbase"） */
    createModel(model: string, options?: Parameters<AIInstance['createModel']>[1]): ChatModelInstance {
        return this.client.createModel(model, options)
    }

    /** 创建图像生成模型：provider 如 'hunyuan-image' */
    createImageModel<T extends 'hunyuan-image' | (string & {})>(provider: T): ImageModelInstance {
        return this.client.createImageModel(provider)
    }

    /** 注册函数工具，供大模型在对话中自动调用 */
    registerFunctionTool(functionTool: Parameters<AIInstance['registerFunctionTool']>[0]): void {
        this.client.registerFunctionTool(functionTool)
    }

    /** 注册自定义模型构造函数 */
    registerModel(name: string, model: Parameters<AIInstance['registerModel']>[1]): void {
        this.client.registerModel(name, model)
    }

    /** Bot（Agent）交互子门面 */
    get bot(): BotInstance {
        return this.client.bot
    }
}
