/**
 * AI 能力服务门面：完整封装官方 app.ai() 的模型生成、图像生成与 Bot（Agent）交互入口。
 * 复用约定：方法签名与返回类型从 @cloudbase/js-sdk/ai 官方真实方法推导，文档语义化响应按文档字段收窄；
 * 底层模型实例、Bot 与错误契约均沿用官方，不重复实现生成逻辑、不归一错误。
 * 关键约束：缓存同一 AI 实例使 registerFunctionTool/registerModel 对后续 createModel 生效；
 * 封装官方 Bot 全部 20 个方法（文档 10 个 + 文档外 10 个），文档外方法返回官方 Object 或流；
 * 图像生成限 Node.js；服务端运行环境的判断由消费端负责。
 */
import type { HunyuanARGenerateImageInput, HunyuanARGenerateImageOutput, ReqOptions } from '@cloudbase/js-sdk/ai'
import type { CloudBaseApp } from '../../core'
import type {
    AIInstance,
    BotCreateConversationInput,
    BotCreateInput,
    BotDeleteConversationInput,
    BotDeleteInput,
    BotGenerateBotInput,
    BotGenerateImageInput,
    BotGetChatRecordsInput,
    BotGetConversationInput,
    BotGetFeedbackInput,
    BotGetInput,
    BotGetPreviewInput,
    BotGetRecommendQuestionsInput,
    BotGetTextToSpeechResultInput,
    BotInfo,
    BotInstance,
    BotListInput,
    BotListResult,
    BotSendFeedbackInput,
    BotSendMessageInput,
    BotSpeechToTextInput,
    BotStreamResult,
    BotTextToSpeechInput,
    BotUpdateInput,
    BotUploadFilesInput,
    ChatGenerateTextInput,
    ChatGenerateTextResult,
    ChatModelInstance,
    ChatRecordsResult,
    ChatStreamTextInput,
    ChatStreamTextResult,
    Conversation,
    ConversationListResult,
    FeedbackResult,
    ImageModelInstance,
} from './types'

export type {
    AIInstance,
    BotCreateConversationInput,
    BotCreateInput,
    BotDeleteConversationInput,
    BotDeleteInput,
    BotFeedback,
    BotGenerateBotInput,
    BotGenerateImageInput,
    BotGetChatRecordsInput,
    BotGetConversationInput,
    BotGetFeedbackInput,
    BotGetInput,
    BotGetPreviewInput,
    BotGetRecommendQuestionsInput,
    BotGetTextToSpeechResultInput,
    BotInfo,
    BotInstance,
    BotListInput,
    BotListResult,
    BotSendFeedbackInput,
    BotSendMessageInput,
    BotSpeechToTextInput,
    BotStreamResult,
    BotTextToSpeechInput,
    BotUpdateInput,
    BotUploadFilesInput,
    ChatGenerateTextInput,
    ChatGenerateTextResult,
    ChatModelInstance,
    ChatRecord,
    ChatRecordsResult,
    ChatStreamTextInput,
    ChatStreamTextResult,
    Conversation,
    ConversationListResult,
    FeedbackResult,
    ImageModelInstance,
} from './types'

/** 图像生成 provider：对齐官方 createImageModel 的泛型约束 */
export type ImageProvider = 'hunyuan-image' | 'cloudbase' | (string & {})

/**
 * AI 服务门面。
 * 返回的模型实例与 Bot 均为官方对象，generateText/streamText/generateImage 及 Bot 各方法
 * 按官方文档使用；门面额外收敛了文档方法的入参与返回类型，便于静态检查。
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

    /** 创建图像生成模型：provider 如 'hunyuan-image'；图像生成仅限 Node.js 环境 */
    createImageModel<T extends ImageProvider>(provider: T): ImageModelInstance<T> {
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

    /** 对话生成：委托官方模型实例，结果体含 text/messages/usage/rawResponses 与可选 error */
    generateText(input: ChatGenerateTextInput, options?: ReqOptions): Promise<ChatGenerateTextResult> {
        return this.createModel('cloudbase').generateText(input, options)
    }

    /** 流式对话生成：委托官方模型实例，textStream/dataStream 为官方异步流 */
    streamText(input: ChatStreamTextInput, options?: ReqOptions): Promise<ChatStreamTextResult> {
        return this.createModel('cloudbase').streamText(input, options)
    }

    /** 图像生成：委托官方图像模型实例（仅服务端可用，默认 hunyuan-image provider） */
    generateImage(input: HunyuanARGenerateImageInput): Promise<HunyuanARGenerateImageOutput> {
        return this.createImageModel('hunyuan-image').generateImage(input)
    }

    /** Bot（Agent）交互子门面：返回官方 Bot 实例 */
    get bot(): BotInstance {
        return this.client.bot
    }

    /** 获取指定 Agent 信息 */
    botGet(props: BotGetInput, options?: ReqOptions): Promise<BotInfo> {
        return this.bot.get(props, options) as Promise<BotInfo>
    }

    /** 批量获取 Agent 列表 */
    botList(props: BotListInput, options?: ReqOptions): Promise<BotListResult> {
        return this.bot.list(props, options) as Promise<BotListResult>
    }

    /** 与 Agent 对话：返回官方流式结果 */
    botSendMessage(props: BotSendMessageInput, options?: ReqOptions): Promise<BotStreamResult> {
        return this.bot.sendMessage(props, options)
    }

    /** 获取 Agent 聊天记录 */
    botGetChatRecords(props: BotGetChatRecordsInput, options?: ReqOptions): Promise<ChatRecordsResult> {
        return this.bot.getChatRecords(props, options) as Promise<ChatRecordsResult>
    }

    /** 发送聊天记录反馈：官方返回 Object，门面归一为 void */
    botSendFeedback(props: BotSendFeedbackInput, options?: ReqOptions): Promise<void> {
        return this.bot.sendFeedback(props, options).then(() => undefined)
    }

    /** 获取反馈信息 */
    botGetFeedback(props: BotGetFeedbackInput, options?: ReqOptions): Promise<FeedbackResult> {
        return this.bot.getFeedback(props, options) as Promise<FeedbackResult>
    }

    /** 上传云存储文件至 Agent（用于文档聊天）：官方返回 Object，门面归一为 void */
    botUploadFiles(props: BotUploadFilesInput, options?: ReqOptions): Promise<void> {
        return this.bot.uploadFiles(props, options).then(() => undefined)
    }

    /** 获取推荐问题：返回官方流式结果 */
    botGetRecommendQuestions(props: BotGetRecommendQuestionsInput, options?: ReqOptions): Promise<BotStreamResult> {
        return this.bot.getRecommendQuestions(props, options)
    }

    /** 创建与 Agent 的新对话会话 */
    botCreateConversation(props: BotCreateConversationInput, options?: ReqOptions): Promise<Conversation> {
        return this.bot.createConversation(props, options) as Promise<Conversation>
    }

    /** 获取 Agent 的对话列表 */
    botGetConversation(props: BotGetConversationInput, options?: ReqOptions): Promise<ConversationListResult> {
        return this.bot.getConversation(props, options) as Promise<ConversationListResult>
    }

    // ── 文档外方法：官方 Bot 类提供但 ai.md 未列出，返回官方契约 ──

    /** 创建 Agent：返回官方 Object */
    botCreate(props: BotCreateInput, options?: ReqOptions): ReturnType<BotInstance['create']> {
        return this.bot.create(props, options)
    }

    /** 更新 Agent：返回官方 Object */
    botUpdate(props: BotUpdateInput, options?: ReqOptions): ReturnType<BotInstance['update']> {
        return this.bot.update(props, options)
    }

    /** 删除 Agent：返回官方 Object */
    botDelete(props: BotDeleteInput, options?: ReqOptions): ReturnType<BotInstance['delete']> {
        return this.bot.delete(props, options)
    }

    /** 删除对话会话：返回官方 Object */
    botDeleteConversation(props: BotDeleteConversationInput, options?: ReqOptions): ReturnType<BotInstance['deleteConversation']> {
        return this.bot.deleteConversation(props, options)
    }

    /** 语音转文字：返回官方 Object */
    botSpeechToText(props: BotSpeechToTextInput, options?: ReqOptions): ReturnType<BotInstance['speechToText']> {
        return this.bot.speechToText(props, options)
    }

    /** 文字转语音：返回官方 Object */
    botTextToSpeech(props: BotTextToSpeechInput, options?: ReqOptions): ReturnType<BotInstance['textToSpeech']> {
        return this.bot.textToSpeech(props, options)
    }

    /** 查询文字转语音结果：返回官方 Object */
    botGetTextToSpeechResult(props: BotGetTextToSpeechResultInput, options?: ReqOptions): ReturnType<BotInstance['getTextToSpeechResult']> {
        return this.bot.getTextToSpeechResult(props, options)
    }

    /** 生成 Agent：返回官方流式结果 */
    botGenerateBot(props: BotGenerateBotInput, options?: ReqOptions): Promise<BotStreamResult> {
        return this.bot.generateBot(props, options)
    }

    /** 预览 Agent：返回官方流式结果 */
    botGetPreview(props: BotGetPreviewInput, options?: ReqOptions): Promise<BotStreamResult> {
        return this.bot.getPreview(props, options)
    }

    /** Bot 内置生图：返回官方 Object（区别于图像模型 generateImage） */
    botGenerateImage(props: BotGenerateImageInput, options?: ReqOptions): ReturnType<BotInstance['generateImage']> {
        return this.bot.generateImage(props, options)
    }
}
