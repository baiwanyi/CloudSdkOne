/**
 * 存储上传策略测试：覆盖路径穿越、大小、MIME、扩展名白名单与签名有效期边界。
 * 复用约定：仅验证 adapters/storage 的纯函数，不依赖云存储服务或网络。
 * 关键约束：非法路径必须在调用官方上传接口前被拒绝；未显式提供上限时不施加全局有效期上限。
 */
import { describe, expect, it, vi } from 'vitest'
import { validatePresignExpiry, validateUploadPolicy } from '../adapters/storage'
import { CloudBaseSdkError } from '../core'
import type { UploadPolicyOptions } from '../types'

vi.mock('@cloudbase/js-sdk', () => ({
    default: {
        init: () => ({}),
        getCloudbaseContext: () => ({}),
    },
}))

function expectErrorCode(fn: () => void, code: string): void {
    try {
        fn()
    } catch (error) {
        expect(CloudBaseSdkError.is(error)).toBe(true)
        if (CloudBaseSdkError.is(error)) {
            expect(error.code).toBe(code)
        }
        return
    }
    throw new Error('应当抛出 CloudBaseSdkError')
}

const config = { allowedMimeTypes: ['image/png'], allowedExtensions: ['.png'], maxFileSize: 1024 }
const baseOptions: UploadPolicyOptions = {
    cloudPath: 'images/a.png',
    fileBody: new Uint8Array([1, 2, 3]),
    mimeType: 'image/png',
}

describe('validateUploadPolicy', () => {
    it('合法上传策略通过校验', () => {
        expect(() => validateUploadPolicy(baseOptions, config)).not.toThrow()
    })

    it('拒绝编码穿越与控制字符路径', () => {
        expectErrorCode(
            () => validateUploadPolicy({ ...baseOptions, cloudPath: 'images/%2e%2e/a.png' }, config),
            'STORAGE_INVALID_PATH',
        )
        expectErrorCode(
            () => validateUploadPolicy({ ...baseOptions, cloudPath: 'images/a\u0001.png' }, config),
            'STORAGE_INVALID_PATH',
        )
    })

    it('拒绝超限文件、非白名单 MIME 与扩展名', () => {
        expectErrorCode(
            () => validateUploadPolicy(baseOptions, { ...config, maxFileSize: 2 }),
            'STORAGE_FILE_TOO_LARGE',
        )
        expectErrorCode(
            () => validateUploadPolicy({ ...baseOptions, mimeType: 'text/plain' }, config),
            'STORAGE_MIME_NOT_ALLOWED',
        )
        expectErrorCode(
            () => validateUploadPolicy({ ...baseOptions, cloudPath: 'images/a.jpg' }, config),
            'STORAGE_EXTENSION_NOT_ALLOWED',
        )
    })

    it('拒绝冲突的输入形态与缺少大小的本地路径', () => {
        expectErrorCode(
            () => validateUploadPolicy({ ...baseOptions, filePath: baseOptions.fileBody }, config),
            'STORAGE_INVALID_OPTIONS',
        )
        expectErrorCode(
            () => validateUploadPolicy({ cloudPath: 'images/a.png', filePath: { filePath: '/tmp/a.png' } }, config),
            'STORAGE_FILE_SIZE_REQUIRED',
        )
    })
})

describe('validatePresignExpiry', () => {
    it('缺省返回 300 秒', () => {
        expect(validatePresignExpiry()).toBe(300)
    })

    it('合法值取整并返回', () => {
        expect(validatePresignExpiry(60.9)).toBe(60)
    })

    it('未显式提供上限时保留请求值，不再全局限制 900 秒', () => {
        expect(validatePresignExpiry(1000)).toBe(1000)
        expect(validatePresignExpiry(3600)).toBe(3600)
        expect(validatePresignExpiry(1000, 100)).toBe(100)
    })

    it('非法值回退到缺省值', () => {
        expect(validatePresignExpiry(0)).toBe(300)
        expect(validatePresignExpiry(Number.NaN)).toBe(300)
    })
})
