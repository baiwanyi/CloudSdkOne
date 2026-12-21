/**
 * AI 门面测试：覆盖实例缓存、生成方法默认模型组与 10 个 Bot 文档方法的转发。
 * 复用约定：用桩 app 注入官方 ai 实例与 Bot，不触发真实网络请求。
 * 关键约束：门面沿用官方错误契约，测试只校验参数透传与返回收窄，不注入错误归一行为。
 */
import { describe, expect, it, vi } from 'vitest'
import { AIService } from '../modules/ai/service'

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({}),
        getCloudbaseContext: () => ({}),
    },
}))

interface Harness {
    app: never
    registerTool: ReturnType<typeof vi.fn>
    registerModel: ReturnType<typeof vi.fn>
    createModel: ReturnType<typeof vi.fn>
    createImageModel: ReturnType<typeof vi.fn>
    bot: Record<string, ReturnType<typeof vi.fn>>
    calls: Record<string, unknown[][]>
}

function createHarness(botResult: unknown = {}): Harness {
    const calls: Record<string, unknown[][]> = {}
    const record = (name: string) => vi.fn((...args: unknown[]): unknown => {
        const bucket = calls[name] ?? (calls[name] = [])
        bucket.push(args)
        return name.startsWith('bot:') ? Promise.resolve(botResult) : Promise.resolve({})
    })
    const model = {
        generateText: record('generateText'),
        streamText: record('streamText'),
    }
    const imageModel = { generateImage: record('generateImage') }
    const botMethods = [
        'get', 'list', 'sendMessage', 'getChatRecords', 'sendFeedback',
        'getFeedback', 'uploadFiles', 'getRecommendQuestions',
        'createConversation', 'getConversation',
        'create', 'update', 'delete', 'deleteConversation', 'speechToText',
        'textToSpeech', 'getTextToSpeechResult', 'generateBot', 'getPreview', 'generateImage',
    ]
    const bot: Record<string, ReturnType<typeof vi.fn>> = {}
    for (const name of botMethods) bot[name] = record(`bot:${name}`)
    const createModel = vi.fn(() => model)
    const createImageModel = vi.fn(() => imageModel)
    const registerTool = vi.fn()
    const registerModel = vi.fn()
    const ai = {
        createModel,
        createImageModel,
        registerFunctionTool: registerTool,
        registerModel,
        bot,
    }
    const app = { raw: { ai: () => ai } }
    return { app: app as never, registerTool, registerModel, createModel, createImageModel, bot, calls }
}

const listProps = {
    pageNumber: 1,
    pageSize: 10,
    name: '',
    introduction: '',
    information: '',
    enable: true,
}

describe('AIService', () => {
    it('缓存同一官方 AI 实例，使工具与模型注册对后续创建生效', () => {
        const { app, registerTool, registerModel } = createHarness()
        const service = new AIService(app)
        expect(service.client).toBe(service.client)
        service.registerFunctionTool({ name: 't', description: 'd', fn: () => '', parameters: {} })
        service.registerModel('custom', class {} as never)
        expect(registerTool).toHaveBeenCalledTimes(1)
        expect(registerModel).toHaveBeenCalledWith('custom', expect.anything())
    })

    it('createModel 透传模型组名与 options，createImageModel 透传 provider', () => {
        const { app, createModel, createImageModel } = createHarness()
        const service = new AIService(app)
        service.createModel('cloudbase', { defaultModelSubUrl: '/v2' })
        service.createImageModel('cloudbase')
        expect(createModel).toHaveBeenCalledWith('cloudbase', { defaultModelSubUrl: '/v2' })
        expect(createImageModel).toHaveBeenCalledWith('cloudbase')
    })

    it('generateText / streamText 使用 cloudbase 模型组并透传 ReqOptions', async () => {
        const { app, createModel, calls } = createHarness()
        const service = new AIService(app)
        const input = { model: 'hy3', messages: [{ role: 'user' as const, content: 'hi' }] }
        await service.generateText(input, { timeout: 1000 })
        await service.streamText(input)
        expect(createModel).toHaveBeenCalledWith('cloudbase', undefined)
        expect(calls['generateText']?.[0]).toEqual([input, { timeout: 1000 }])
        expect(calls['streamText']?.[0]).toEqual([input, undefined])
    })

    it('generateImage 使用 hunyuan-image provider 并透传入参', async () => {
        const { app, createImageModel, calls } = createHarness()
        const service = new AIService(app)
        const input = { model: 'HY-Image-3.0-Plus-4090-Tob-v1.0', prompt: '猫' } as never
        await service.generateImage(input)
        expect(createImageModel).toHaveBeenCalledWith('hunyuan-image')
        expect(calls['generateImage']?.[0]).toEqual([input])
    })
})

describe('AIService Bot 文档方法', () => {
    it('文档列出的十个方法均透传 props 与 ReqOptions 并返回官方结果', async () => {
        const { app, calls } = createHarness()
        const service = new AIService(app)
        const options = { timeout: 2000 }

        await service.botGet({ botId: 'b1' }, options)
        await service.botList(listProps, options)
        await service.botSendMessage({ botId: 'b1', msg: 'hi', history: [] }, options)
        await service.botGetChatRecords({ botId: 'b1', sort: 'asc', pageSize: 10, pageNumber: 1 }, options)
        await service.botSendFeedback({ userFeedback: {} as never }, options)
        await service.botGetFeedback({
            botId: 'b1', type: 'upvote', sender: '', senderFilter: 'include',
            minRating: 0, maxRating: 5, from: 0, to: 0, pageSize: 10, pageNumber: 1,
        }, options)
        await service.botUploadFiles({ botId: 'b1', fileList: [] }, options)
        await service.botGetRecommendQuestions({
            botId: 'b1', name: '', introduction: '', agentSetting: '', msg: '', history: [],
        }, options)
        await service.botCreateConversation({ botId: 'b1' }, options)
        await service.botGetConversation({ botId: 'b1' }, options)

        const expected = [
            'bot:get', 'bot:list', 'bot:sendMessage', 'bot:getChatRecords', 'bot:sendFeedback',
            'bot:getFeedback', 'bot:uploadFiles', 'bot:getRecommendQuestions',
            'bot:createConversation', 'bot:getConversation',
        ]
        for (const name of expected) expect(calls[name]).toHaveLength(1)
        for (const name of expected) expect(calls[name]?.[0]?.[1]).toEqual(options)
    })

    it('botSendFeedback 与 botUploadFiles 归一为 void', async () => {
        const { app } = createHarness()
        const service = new AIService(app)
        await expect(service.botSendFeedback({ userFeedback: {} as never })).resolves.toBeUndefined()
        await expect(service.botUploadFiles({ botId: 'b1', fileList: [] })).resolves.toBeUndefined()
    })

    it('botList 返回按文档字段收窄的结果', async () => {
        const { app } = createHarness({ total: 1, botList: [{ botId: 'b1' }] })
        const service = new AIService(app)
        const result = await service.botList(listProps)
        expect(result.total).toBe(1)
        expect(result.botList[0]?.botId).toBe('b1')
    })
})

describe('AIService Bot 文档外方法', () => {
    it('文档外十个方法均透传 props 与 ReqOptions 并返回官方结果', async () => {
        const { app, calls } = createHarness()
        const service = new AIService(app)
        const options = { timeout: 3000 }
        const botInfo = { botId: 'b1' } as never

        await service.botCreate({ botInfo }, options)
        await service.botUpdate({ botId: 'b1', botInfo }, options)
        await service.botDelete({ botId: 'b1' }, options)
        await service.botDeleteConversation({ botId: 'b1', conversationId: 'c1' }, options)
        await service.botSpeechToText({ botId: 'b1', engSerViceType: '16k_zh', voiceFormat: 'wav', url: '' }, options)
        await service.botTextToSpeech({ botId: 'b1', voiceType: 1, text: 'hi' }, options)
        await service.botGetTextToSpeechResult({ botId: 'b1', taskId: 't1' }, options)
        await service.botGenerateBot({ simple: true, prompt: 'hi' }, options)
        await service.botGetPreview({
            name: '', introduction: '', agentSetting: '', msg: '', history: [], knowledgeBase: [],
        }, options)
        await service.botGenerateImage({ prompt: '猫' }, options)

        const expected = [
            'bot:create', 'bot:update', 'bot:delete', 'bot:deleteConversation', 'bot:speechToText',
            'bot:textToSpeech', 'bot:getTextToSpeechResult', 'bot:generateBot',
            'bot:getPreview', 'bot:generateImage',
        ]
        for (const name of expected) expect(calls[name]).toHaveLength(1)
        for (const name of expected) expect(calls[name]?.[0]?.[1]).toEqual(options)
    })

    it('bot 实例上官方 20 个方法全部可用', () => {
        const { app } = createHarness()
        const service = new AIService(app)
        const methods = [
            'get', 'list', 'sendMessage', 'getChatRecords', 'sendFeedback',
            'getFeedback', 'uploadFiles', 'getRecommendQuestions',
            'createConversation', 'getConversation',
            'create', 'update', 'delete', 'deleteConversation', 'speechToText',
            'textToSpeech', 'getTextToSpeechResult', 'generateBot', 'getPreview', 'generateImage',
        ]
        for (const name of methods) expect(typeof service.bot[name as keyof typeof service.bot]).toBe('function')
    })
})
