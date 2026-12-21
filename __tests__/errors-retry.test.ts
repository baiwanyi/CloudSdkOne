/**
 * 错误与重试测试：覆盖未知错误归一、生产脱敏、不存在判定与指数退避的终止条件。
 * 复用约定：只验证 core 暴露的纯函数与异步编排，不访问 CloudBase 服务。
 * 关键约束：仅网络/系统类错误可重试，取消信号与总时限必须立即终止。
 */
import { describe, expect, it, vi } from 'vitest'
import { CloudBaseSdkError, isNotFoundErrorCode, withRetry } from '../core'

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({}),
        getCloudbaseContext: () => ({}),
    },
}))

describe('CloudBaseSdkError', () => {
    it('归一未知错误并按码推断分类', () => {
        const error = CloudBaseSdkError.from({ code: 'AUTH_FAILED', message: '登录失败' })
        expect(error.code).toBe('AUTH_FAILED')
        expect(error.category).toBe('auth')
    })

    it('生产环境序列化泛化消息并剔除堆栈', () => {
        const error = new CloudBaseSdkError('DB_FAIL', 'database', '内部明细', { isProduction: true })
        expect(error.toJSON()).toEqual({ code: 'DB_FAIL', category: 'database', message: '服务器内部错误' })
    })

    it('识别常见资源不存在错误码', () => {
        expect(isNotFoundErrorCode({ code: 'COLLECTION_NOT_EXIST' })).toBe(true)
        expect(isNotFoundErrorCode({ code: 'STORAGE_FILE_NOT_FOUND' })).toBe(true)
        expect(isNotFoundErrorCode({ code: 'AUTH_FAILED' })).toBe(false)
    })
})

describe('withRetry', () => {
    it('首次成功不触发重试', async () => {
        let attempts = 0
        const result = await withRetry(async () => {
            attempts += 1
            return 'ok'
        })
        expect(result).toBe('ok')
        expect(attempts).toBe(1)
    })

    it('瞬时网络错误按退避重试后成功', async () => {
        let attempts = 0
        const result = await withRetry(async () => {
            attempts += 1
            if (attempts < 3) throw new Error('ETIMEDOUT: timeout')
            return 'ok'
        }, { initialDelayMs: 1, maxDelayMs: 2 })
        expect(result).toBe('ok')
        expect(attempts).toBe(3)
    })

    it('不可重试错误立即终止', async () => {
        let attempts = 0
        await expect(withRetry(async () => {
            attempts += 1
            throw new Error('参数错误')
        })).rejects.toMatchObject({ code: 'UNKNOWN' })
        expect(attempts).toBe(1)
    })

    it('取消信号终止重试', async () => {
        const controller = new AbortController()
        controller.abort('已取消')
        await expect(withRetry(async () => 'ok', { signal: controller.signal })).rejects.toBeInstanceOf(CloudBaseSdkError)
    })
})
