/**
 * 云存储上传策略薄适配：路径、大小、MIME、扩展名与签名有效期白名单校验。
 * 复用约定：纯函数，消费端在调用官方存储 API 前使用；失败统一抛 CloudBaseSdkError；
 * 策略入参使用 UploadPolicyOptions 旧口径，与官方 v4 的 UploadOptions 分开，避免同名冲突。
 * 关键约束：路径解码后按白名单校验，禁止编码穿越与控制字符；有效期仅在显式传入上限时钳制，
 * 不施加全局秒数上限；所有数值边界收敛在本文件。
 */
import type { BlobLike, StorageSecurityConfig, UploadPolicyBody, UploadPolicyOptions } from '../types'
import { CloudBaseSdkError, isRecord } from '../core'

/** 默认签名有效期（秒） */
const DEFAULT_EXPIRY = 300
/** 上传路径白名单 */
const UPLOAD_PATH_PATTERN = /^[A-Za-z0-9_\-/]+(\.[A-Za-z0-9_-]+)?$/u

/** 判断是否为浏览器 File/Blob 结构 */
function isBlobLike(value: unknown): value is BlobLike {
    return isRecord(value) && typeof value['size'] === 'number' && !('filePath' in value)
}

/** 推断文件大小 */
function inferSize(body: UploadPolicyBody | undefined): number {
    if (body === undefined) return 0
    if (typeof body === 'string') return new TextEncoder().encode(body).byteLength
    if (body instanceof Uint8Array) return body.byteLength
    if (isBlobLike(body)) return body.size
    return 0
}

/** 推断 MIME 类型 */
function inferMimeType(body: UploadPolicyBody | undefined): string | undefined {
    if (typeof body === 'string') return 'text/plain'
    if (isBlobLike(body) && typeof body.type === 'string' && body.type.length > 0) return body.type
    return undefined
}

/** 校验上传路径：解码后拒绝编码穿越、控制字符、绝对路径与冒号 */
function validateUploadPath(path: string): void {
    if (path.trim().length === 0) {
        throw new CloudBaseSdkError('STORAGE_INVALID_PATH', 'storage', '上传路径不能为空')
    }
    let decoded: string
    try {
        decoded = decodeURIComponent(path)
    } catch {
        throw new CloudBaseSdkError('STORAGE_INVALID_PATH', 'storage', '上传路径包含非法编码')
    }
    if (decoded.includes('..') || decoded.includes('\\') || decoded.includes(':')) {
        throw new CloudBaseSdkError('STORAGE_INVALID_PATH', 'storage', `上传路径包含非法字符: ${path}`)
    }
    const hasControlChar = Array.from(decoded).some((char) => {
        const code = char.charCodeAt(0)
        return code <= 0x1f || code === 0x7f
    })
    if (hasControlChar || decoded.includes('//')) {
        throw new CloudBaseSdkError('STORAGE_INVALID_PATH', 'storage', `上传路径包含非法字符: ${path}`)
    }
    if (decoded.startsWith('/') || decoded.startsWith('~') || decoded.startsWith('.') || decoded.endsWith('/')) {
        throw new CloudBaseSdkError('STORAGE_INVALID_PATH', 'storage', `上传路径格式非法: ${path}`)
    }
    if (!UPLOAD_PATH_PATTERN.test(decoded)) {
        throw new CloudBaseSdkError('STORAGE_INVALID_PATH', 'storage', `上传路径格式非法: ${path}`)
    }
}

/** 归一化 MIME：去参数、转小写 */
function normalizeMimeType(value: string | undefined): string | undefined {
    if (value === undefined) return undefined
    const base = value.split(';')[0]?.trim().toLowerCase()
    return base === '' || base === undefined ? undefined : base
}

/** 归一化预签名有效期：显式提供上限时才钳制，不再施加全局 900 秒限制 */
function sanitizePresignExpiry(expiry?: number, maxExpiry?: number): number {
    const value = expiry === undefined || !Number.isFinite(expiry) || expiry <= 0
        ? DEFAULT_EXPIRY
        : Math.floor(expiry)
    if (maxExpiry === undefined || !Number.isFinite(maxExpiry) || maxExpiry <= 0) return value
    return Math.min(value, Math.floor(maxExpiry))
}

/** 解析上传内容与推断值：显式 size/mimeType 优先 */
function resolveUploadContent(options: UploadPolicyOptions): { body: UploadPolicyBody | undefined; size: number; mimeType: string | undefined } {
    if (options.filePath !== undefined && options.fileBody !== undefined) {
        throw new CloudBaseSdkError('STORAGE_INVALID_OPTIONS', 'storage', 'filePath 与 fileBody 不能同时提供')
    }
    const body = options.filePath ?? options.fileBody
    if (isRecord(body) && 'filePath' in body && options.size === undefined) {
        throw new CloudBaseSdkError('STORAGE_FILE_SIZE_REQUIRED', 'storage', '本地路径上传必须提供 size')
    }
    return {
        body,
        size: options.size ?? inferSize(body),
        mimeType: normalizeMimeType(options.mimeType ?? inferMimeType(body)),
    }
}

/** 校验文件大小 */
function validateUploadSize(size: number, maxSize?: number): void {
    if (!Number.isFinite(size) || size < 0) {
        throw new CloudBaseSdkError('STORAGE_FILE_SIZE_INVALID', 'storage', '文件大小必须是非负有限数值')
    }
    if (maxSize === undefined) return
    if (!Number.isFinite(maxSize) || maxSize <= 0) {
        throw new CloudBaseSdkError('STORAGE_MAX_SIZE_INVALID', 'storage', 'maxFileSize 必须是正数')
    }
    if (size > maxSize) {
        throw new CloudBaseSdkError('STORAGE_FILE_TOO_LARGE', 'storage', `文件大小 ${size} 超过上限 ${maxSize}`)
    }
}

/** 校验 MIME 白名单 */
function validateUploadMime(mimeType: string | undefined, allowed?: readonly string[]): void {
    if (allowed === undefined || allowed.length === 0) return
    const normalized = allowed.map((item) => normalizeMimeType(item) ?? item.toLowerCase())
    if (!mimeType || !normalized.includes(mimeType)) {
        throw new CloudBaseSdkError('STORAGE_MIME_NOT_ALLOWED', 'storage', `不允许的 MIME 类型: ${mimeType ?? '未知'}`)
    }
}

/** 校验扩展名白名单 */
function validateUploadExtension(cloudPath: string, allowed?: readonly string[]): void {
    if (allowed === undefined || allowed.length === 0) return
    const dot = cloudPath.lastIndexOf('.')
    const ext = dot === -1 ? '' : cloudPath.slice(dot + 1).toLowerCase()
    if (!allowed.some((item) => item.replace(/^\./, '').toLowerCase() === ext)) {
        throw new CloudBaseSdkError('STORAGE_EXTENSION_NOT_ALLOWED', 'storage', `不允许的文件扩展名: ${ext}`)
    }
}

/** 校验上传策略：路径、MIME、扩展名与大小白名单 */
export function validateUploadPolicy(options: UploadPolicyOptions, config?: StorageSecurityConfig): void {
    validateUploadPath(options.cloudPath)
    const { size, mimeType } = resolveUploadContent(options)
    validateUploadSize(size, config?.maxFileSize)
    validateUploadMime(mimeType, config?.allowedMimeTypes)
    validateUploadExtension(options.cloudPath, config?.allowedExtensions)
}

/** 校验并钳制临时链接有效期 */
export function validatePresignExpiry(expiry?: number, maxExpiry?: number): number {
    return sanitizePresignExpiry(expiry, maxExpiry)
}
