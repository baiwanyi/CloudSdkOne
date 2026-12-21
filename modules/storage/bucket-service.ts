/**
 * 云存储 Bucket 门面：基于官方 app.storage.from(bucket) 的完整对象与 Bucket 管理能力。
 * 复用约定：所有对象方法参数与返回值沿用官方 { data, error } 契约，不重复归一错误；
 * 归属前缀校验在 path.ts 收口，服务端 RLS 与 storage.objects 策略是最终权限边界。
 * 关键约束：对象路径必须位于调用方声明的归属前缀内（防跨租户访问）；列举按游标分页并限制总量；
 * Bucket 管理方法直接透传官方，不做归属校验。
 */
import { assertPathInPrefix, normalizePrefix } from './path'
import type {
    BucketFileApi, BucketResult, Bucket, DownloadOptions, DestinationOptions,
    FetchParameters, BucketFileBody, FileOptions, FullObject, ListObjectsResponse,
    ObjectInfo, PublicUrlOptions, SignedUrlOptions, UploadResult,
} from './types'
import type { CloudBaseApp } from '../../core'

/** 默认签名 URL 有效期下限（秒）：5 分钟 */
const DEFAULT_MIN_SIGNED_URL_SECONDS = 300
/** 默认签名 URL 有效期上限（秒）：15 分钟 */
const DEFAULT_MAX_SIGNED_URL_SECONDS = 900
/** 默认单次列举条数上限 */
const DEFAULT_LIST_MAX_OBJECTS = 1_000
/** 默认每页列举条数 */
const DEFAULT_LIST_PAGE_SIZE = 100

/** 服务依赖端口：只需 raw.storage.from(bucket) 与 Bucket 管理 API */
export interface BucketStorageApp {
    readonly raw: CloudBaseApp['raw']
}

/** 服务配置 */
export interface BucketStorageServiceOptions {
    /** 目标桶 ID（Neo 环境 bucket） */
    readonly bucket: string
    /** 签名 URL 有效期下限（秒），默认 300 */
    readonly minSignedUrlSeconds?: number
    /** 签名 URL 有效期上限（秒），默认 900 */
    readonly maxSignedUrlSeconds?: number
}

/** 路径归属范围：对象路径必须位于 prefix 目录下 */
export interface StoragePathScope {
    readonly prefix: string
}

/** 单对象签名 URL 选项 */
export interface BucketSignedUrlOptions extends StoragePathScope {
    readonly expiresIn?: number
    readonly download?: string | boolean
}

/** 批量签名 URL 选项 */
export interface BucketBatchSignedUrlOptions extends StoragePathScope {
    readonly expiresIn?: number
}

/** 列举选项 */
export interface BucketListOptions {
    readonly maxObjects?: number
    readonly pageSize?: number
}

/** 列举结果：isTruncated 为真表示达到上限仍有更多对象未遍历 */
export interface BucketListResult {
    readonly paths: readonly string[]
    readonly isTruncated: boolean
}

/** 孤儿清理选项 */
export interface OrphanCleanupOptions extends BucketListOptions {
    readonly prefix: string
    readonly isReferenced: (path: string) => boolean | Promise<boolean>
    readonly dryRun?: boolean
}

/** 孤儿清理结果 */
export interface OrphanCleanupResult {
    readonly scanned: number
    readonly orphans: readonly string[]
    readonly deleted: readonly string[]
    readonly isTruncated: boolean
}

/** 校验正整数选项 */
function readPositiveInteger(value: unknown, fallback: number, label: string): number {
    const resolved = value ?? fallback
    if (typeof resolved !== 'number' || !Number.isInteger(resolved) || resolved <= 0) {
        throw new TypeError(`${label}必须是正整数`)
    }
    return resolved
}

/** Bucket 存储服务 */
export class BucketStorageService {
    private readonly app: BucketStorageApp
    private readonly bucket: string
    private readonly minSignedUrlSeconds: number
    private readonly maxSignedUrlSeconds: number

    constructor(app: BucketStorageApp, options: BucketStorageServiceOptions) {
        this.app = app
        this.bucket = options.bucket
        const min = options.minSignedUrlSeconds ?? DEFAULT_MIN_SIGNED_URL_SECONDS
        const max = options.maxSignedUrlSeconds ?? DEFAULT_MAX_SIGNED_URL_SECONDS
        if (!Number.isInteger(min) || !Number.isInteger(max) || min <= 0 || max < min) {
            throw new TypeError('签名 URL 有效期范围不合法')
        }
        this.minSignedUrlSeconds = min
        this.maxSignedUrlSeconds = max
    }

    /** 取官方 Bucket 对象客户端 */
    private files(): BucketFileApi {
        return this.app.raw.storage.from(this.bucket)
    }

    /** 解析签名有效期：缺省取配置下限，必须为范围内的整数秒 */
    private resolveExpiry(expiresIn: number | undefined): number {
        const value = expiresIn ?? this.minSignedUrlSeconds
        if (!Number.isInteger(value) || value < this.minSignedUrlSeconds || value > this.maxSignedUrlSeconds) {
            throw new RangeError(
                `签名 URL 有效期必须是 ${String(this.minSignedUrlSeconds)}–${String(this.maxSignedUrlSeconds)} 秒的整数`,
            )
        }
        return value
    }

    // ── 对象管理（带归属前缀校验，返回官方 { data, error }） ──

    /** 上传对象 */
    upload(path: string, body: BucketFileBody, scope: StoragePathScope, options?: FileOptions): Promise<BucketResult<UploadResult>> {
        return this.files().upload(assertPathInPrefix(path, scope.prefix), body, options)
    }

    /** 覆盖更新对象 */
    update(path: string, body: BucketFileBody, scope: StoragePathScope, options?: FileOptions): Promise<BucketResult<UploadResult>> {
        return this.files().update(assertPathInPrefix(path, scope.prefix), body, options)
    }

    /** 下载对象（返回 thenable，默认 Blob，可 asStream 流式） */
    download(path: string, scope: StoragePathScope, options?: DownloadOptions, parameters?: FetchParameters) {
        return this.files().download(assertPathInPrefix(path, scope.prefix), options, parameters)
    }

    /** 获取对象列表（游标分页，返回官方完整响应含 folders/objects/hasNext/nextCursor） */
    list(path: string | undefined, scope: StoragePathScope | undefined, options?: Parameters<BucketFileApi['list']>[1], parameters?: FetchParameters) {
        const prefix = scope === undefined ? path : assertPathInPrefix(path ?? '', scope.prefix)
        return this.files().list(prefix, options, parameters)
    }

    /** 删除对象（单次最多 100 个，SDK 自动分批） */
    remove(paths: readonly string[], scope: StoragePathScope): Promise<BucketResult<FullObject[]>> {
        const normalized = paths.map((path) => assertPathInPrefix(path, scope.prefix))
        return this.files().remove(normalized)
    }

    /** 复制对象（支持跨 Bucket） */
    copy(fromPath: string, toPath: string, scope: StoragePathScope, options?: DestinationOptions): Promise<BucketResult<{ path: string }>> {
        return this.files().copy(
            assertPathInPrefix(fromPath, scope.prefix),
            assertPathInPrefix(toPath, scope.prefix),
            options,
        )
    }

    /** 移动对象（复制到目标后删除源，支持跨 Bucket） */
    move(fromPath: string, toPath: string, scope: StoragePathScope, options?: DestinationOptions): Promise<BucketResult<{ message: string }>> {
        return this.files().move(
            assertPathInPrefix(fromPath, scope.prefix),
            assertPathInPrefix(toPath, scope.prefix),
            options,
        )
    }

    /** 获取对象元信息 */
    info(path: string, scope: StoragePathScope): Promise<BucketResult<ObjectInfo>> {
        return this.files().info(assertPathInPrefix(path, scope.prefix))
    }

    /** 判断对象是否存在 */
    exists(path: string, scope: StoragePathScope): Promise<BucketResult<boolean>> {
        return this.files().exists(assertPathInPrefix(path, scope.prefix))
    }

    /** 生成单个对象签名下载 URL */
    createSignedUrl(path: string, options: BucketSignedUrlOptions): Promise<BucketResult<{ fullSignedURL: string }>> {
        const objectPath = assertPathInPrefix(path, options.prefix)
        const expiresIn = this.resolveExpiry(options.expiresIn)
        const signedOptions: SignedUrlOptions | undefined = options.download === undefined ? undefined : { download: options.download }
        return this.files().createSignedUrl(objectPath, expiresIn, signedOptions)
    }

    /** 批量生成对象签名下载 URL */
    createSignedUrls(paths: readonly string[], options: BucketBatchSignedUrlOptions): Promise<BucketResult<Array<{ path: string; fullSignedURL: string | null; error: string | null }>>> {
        const normalized = paths.map((path) => assertPathInPrefix(path, options.prefix))
        const expiresIn = this.resolveExpiry(options.expiresIn)
        return this.files().createSignedUrls(normalized, expiresIn)
    }

    /** 生成签名上传 URL（第一阶段），返回与 uploadToSignedUrl 配合的 token */
    createSignedUploadUrl(path: string, scope: StoragePathScope, options?: { upsert?: boolean }) {
        return this.files().createSignedUploadUrl(assertPathInPrefix(path, scope.prefix), options)
    }

    /** 凭签名 token 上传对象（第二阶段，无需登录态） */
    uploadToSignedUrl(path: string, token: string, body: BucketFileBody, scope: StoragePathScope, options?: FileOptions) {
        return this.files().uploadToSignedUrl(assertPathInPrefix(path, scope.prefix), token, body, options)
    }

    /** 获取 public bucket 对象的公开访问 URL（同步，不发请求） */
    getPublicUrl(path: string, scope: StoragePathScope, options?: PublicUrlOptions): { data: { publicUrl: string } } {
        return this.files().getPublicUrl(assertPathInPrefix(path, scope.prefix), options)
    }

    /** 启用错误抛出模式 */
    throwOnError(): BucketFileApi {
        return this.files().throwOnError()
    }

    /** 设置自定义请求头 */
    setHeader(name: string, value: string): BucketFileApi {
        return this.files().setHeader(name, value)
    }

    // ── Bucket 管理（直接透传官方，不做归属校验） ──

    /** 列出 Bucket */
    listBuckets(options?: Parameters<CloudBaseApp['raw']['storage']['listBuckets']>[0]) {
        return this.app.raw.storage.listBuckets(options)
    }

    /** 获取 Bucket 信息 */
    getBucket(bucketId: string) {
        return this.app.raw.storage.getBucket(bucketId)
    }

    /** 创建 Bucket */
    createBucket(bucketId: string, options?: Parameters<CloudBaseApp['raw']['storage']['createBucket']>[1]) {
        return this.app.raw.storage.createBucket(bucketId, options)
    }

    /** 更新 Bucket */
    updateBucket(bucketId: string, options: Parameters<CloudBaseApp['raw']['storage']['updateBucket']>[1]) {
        return this.app.raw.storage.updateBucket(bucketId, options)
    }

    /** 删除 Bucket */
    deleteBucket(bucketId: string) {
        return this.app.raw.storage.deleteBucket(bucketId)
    }

    // ── 聚合工具（基于官方 list 游标分页） ──

    /**
     * 列举目录前缀下全部对象路径：游标分页遍历，达到 maxObjects 上限时停止并标记截断。
     */
    async listPaths(prefixPath: string, options?: BucketListOptions): Promise<BucketListResult> {
        const prefix = normalizePrefix(prefixPath)
        const maxObjects = readPositiveInteger(options?.maxObjects, DEFAULT_LIST_MAX_OBJECTS, 'maxObjects ')
        const pageSize = readPositiveInteger(options?.pageSize, DEFAULT_LIST_PAGE_SIZE, 'pageSize ')
        const listPrefix = `${prefix}/`
        const paths: string[] = []
        let cursor: string | undefined
        for (;;) {
            const remaining = maxObjects - paths.length
            if (remaining <= 0) return { paths, isTruncated: true }
            const result = await this.files().list(listPrefix, {
                limit: Math.min(pageSize, remaining),
                withDelimiter: false,
                ...(cursor === undefined ? {} : { cursor }),
            })
            if (result.data === null) throw result.error
            const page: ListObjectsResponse = result.data
            for (const entry of page.objects) {
                if (typeof entry.name !== 'string' || entry.name.length === 0) {
                    throw new TypeError('列举对象响应缺少对象路径')
                }
                const objectPath = assertPathInPrefix(entry.name, prefix)
                if (!paths.includes(objectPath)) paths.push(objectPath)
                if (paths.length >= maxObjects && page.hasNext === true) return { paths, isTruncated: true }
            }
            if (page.hasNext !== true) return { paths, isTruncated: false }
            if (typeof page.nextCursor !== 'string' || page.nextCursor.length === 0) {
                throw new TypeError('列举对象响应缺少 nextCursor')
            }
            if (page.nextCursor === cursor) throw new TypeError('列举对象游标未推进')
            cursor = page.nextCursor
        }
    }

    /**
     * 孤儿对象清理：扫描前缀下对象，经 isReferenced 判定未引用者后批量删除。
     * isReferenced 抛错时直接上抛且不执行删除；dryRun 只返回待删清单。
     */
    async cleanupOrphans(options: OrphanCleanupOptions): Promise<OrphanCleanupResult> {
        const listed = await this.listPaths(options.prefix, {
            ...(options.maxObjects === undefined ? {} : { maxObjects: options.maxObjects }),
            ...(options.pageSize === undefined ? {} : { pageSize: options.pageSize }),
        })
        const orphans: string[] = []
        for (const path of listed.paths) {
            if (!await options.isReferenced(path)) orphans.push(path)
        }
        const removed = options.dryRun === true || orphans.length === 0
            ? null
            : await this.remove(orphans, { prefix: options.prefix })
        if (removed && removed.data === null) throw removed.error
        return { scanned: listed.paths.length, orphans, deleted: orphans, isTruncated: listed.isTruncated }
    }
}
