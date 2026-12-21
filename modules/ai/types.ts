/**
 * AI 模块类型契约：官方类型推导 + 文档语义化返回契约。
 * 复用约定：模型实例、Bot 实例、生成入参与流式返回均从 @cloudbase/js-sdk/ai 官方真实方法推导，
 * 避免契约漂移；官方文档声明但 SDK 未导出的响应类型在本文件按文档字段定义。
 * 关键约束：本文件只描述数据形状，不引入错误归一或兜底字段；错误处理沿用官方契约
 * （generateText/streamText 结果体 error 字段，Bot 方法返回 Promise 或拒绝）。
 */
import type { AI, Bot, models } from '@cloudbase/js-sdk/ai'

/** 官方 AI 实例（app.ai() 返回值） */
export type AIInstance = AI
/** 官方对话模型实例（createModel 返回值） */
export type ChatModelInstance = ReturnType<AIInstance['createModel']>
/** 官方图像模型实例（createImageModel 返回值，保留 provider 泛型以匹配 generateImage 重载） */
export type ImageModelInstance<T extends string = 'hunyuan-image'> = InstanceType<typeof models.DefaultImageModel<T>>
/** 官方 Bot 实例（app.ai().bot） */
export type BotInstance = Bot

/** 对话生成入参：从官方 generateText 推导（含 maxSteps/onStepFinish/abortSignal 等 React 能力） */
export type ChatGenerateTextInput = Parameters<ChatModelInstance['generateText']>[0]
/** 对话生成结果：从官方 generateText 推导 */
export type ChatGenerateTextResult = Awaited<ReturnType<ChatModelInstance['generateText']>>
/** 流式生成入参：从官方 streamText 推导 */
export type ChatStreamTextInput = Parameters<ChatModelInstance['streamText']>[0]
/** 流式生成结果：从官方 streamText 推导 */
export type ChatStreamTextResult = Awaited<ReturnType<ChatModelInstance['streamText']>>
/** Agent 流式对话结果：从官方 sendMessage 推导 */
export type BotStreamResult = Awaited<ReturnType<BotInstance['sendMessage']>>

/** Bot.get 入参 */
export type BotGetInput = Parameters<BotInstance['get']>[0]
/** Bot.list 入参 */
export type BotListInput = Parameters<BotInstance['list']>[0]
/** Bot.sendMessage 入参 */
export type BotSendMessageInput = Parameters<BotInstance['sendMessage']>[0]
/** Bot.getChatRecords 入参 */
export type BotGetChatRecordsInput = Parameters<BotInstance['getChatRecords']>[0]
/** Bot.sendFeedback 入参 */
export type BotSendFeedbackInput = Parameters<BotInstance['sendFeedback']>[0]
/** Bot.getFeedback 入参 */
export type BotGetFeedbackInput = Parameters<BotInstance['getFeedback']>[0]
/** Bot.uploadFiles 入参 */
export type BotUploadFilesInput = Parameters<BotInstance['uploadFiles']>[0]
/** Bot.getRecommendQuestions 入参 */
export type BotGetRecommendQuestionsInput = Parameters<BotInstance['getRecommendQuestions']>[0]
/** Bot.createConversation 入参 */
export type BotCreateConversationInput = Parameters<BotInstance['createConversation']>[0]
/** Bot.getConversation 入参 */
export type BotGetConversationInput = Parameters<BotInstance['getConversation']>[0]
/** Bot.create 入参（文档外能力，官方文档 ai.md 未列） */
export type BotCreateInput = Parameters<BotInstance['create']>[0]
/** Bot.update 入参（文档外能力） */
export type BotUpdateInput = Parameters<BotInstance['update']>[0]
/** Bot.delete 入参（文档外能力） */
export type BotDeleteInput = Parameters<BotInstance['delete']>[0]
/** Bot.deleteConversation 入参（文档外能力） */
export type BotDeleteConversationInput = Parameters<BotInstance['deleteConversation']>[0]
/** Bot.speechToText 入参（文档外能力） */
export type BotSpeechToTextInput = Parameters<BotInstance['speechToText']>[0]
/** Bot.textToSpeech 入参（文档外能力） */
export type BotTextToSpeechInput = Parameters<BotInstance['textToSpeech']>[0]
/** Bot.getTextToSpeechResult 入参（文档外能力） */
export type BotGetTextToSpeechResultInput = Parameters<BotInstance['getTextToSpeechResult']>[0]
/** Bot.generateBot 入参（文档外能力，返回官方流式结果） */
export type BotGenerateBotInput = Parameters<BotInstance['generateBot']>[0]
/** Bot.getPreview 入参（文档外能力，返回官方流式结果） */
export type BotGetPreviewInput = Parameters<BotInstance['getPreview']>[0]
/** Bot.generateImage 入参（文档外能力，Bot 内置生图，区别于图像模型 generateImage） */
export type BotGenerateImageInput = Parameters<BotInstance['generateImage']>[0]

/** Agent 信息（文档 Bot.get 返回） */
export interface BotInfo {
    botId: string
    name: string
    introduction: string
    welcomeMessage?: string
    avatar?: string
    background?: string
    isNeedRecommend?: boolean
    type?: string
    agentSetting?: string
    tags?: string[]
    knowledgeBase?: string[]
    initQuestions?: string[]
    enable?: boolean
}

/** Agent 列表结果（文档 Bot.list 返回） */
export interface BotListResult {
    total: number
    botList: BotInfo[]
}

/** 聊天记录条目（文档 Bot.getChatRecords 的 recordList 元素） */
export interface ChatRecord {
    botId: string
    recordId: string
    role: string
    content: string
    conversation: string
    type: string
    image: string
    triggerSrc: string
    replyTo: string
    createTime: string
}

/** 聊天记录查询结果（文档 Bot.getChatRecords 返回） */
export interface ChatRecordsResult {
    total: number
    recordList: ChatRecord[]
}

/** 反馈条目（文档 Bot.getFeedback 的 feedbackList 元素） */
export interface BotFeedback {
    recordId: string
    type: string
    botId: string
    comment: string
    rating: number
    tags: string[]
    input: string
    aiAnswer: string
}

/** 反馈查询结果（文档 Bot.getFeedback 返回） */
export interface FeedbackResult {
    feedbackList: BotFeedback[]
    total: number
}

/** 对话会话（文档 Bot.createConversation 返回 / getConversation 列表元素） */
export interface Conversation {
    conversationId: string
    title: string
    createTime: string
    updateTime: string
    messageCount?: number
}

/** 对话列表结果（文档 Bot.getConversation 返回） */
export interface ConversationListResult {
    total: number
    conversations: Conversation[]
}
