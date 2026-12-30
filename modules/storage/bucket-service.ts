/**
 * 云存储 Bucket 门面：基于官方 app.storage.from(bucket) 提供对象与 Bucket 管理能力。
 * 复用约定：对象方法参数与返回值沿用官方 { data, error } 契约与签名，不重复归一错误；
 * 可选构造配置 prefix 用于归属前缀校验，权限最终由 storage.objects 的 RLS 裁决。
 * 关键约束：配置 prefix 后对象路径必须位于调用方声明的归属前缀内（防跨租户访问），
 * listPaths/cleanupOrphans 的扫描前缀同样受归属校验；同一 Bucket 的官方客户端实例被缓存，
 * 使 throwOnError/setHeader 配置对后续调用持续生效；列举按游标分页并限制总量，签名有效期不做额外硬性钳制。
 */
import { CloudBaseSdkError } from '../../core'
import { assertObjectPath, assertPathInPrefix, normalizePrefix } from './path'
import type { CloudBaseApp } from '../../core'
import type {
    BucketFileApi, BucketFileBody, DownloadOptions, DestinationOptions,
    FetchParameters, FileOptions, PublicUrlOptions, SignedUrlOptions,
} from './types'

/** 默认单次列举条数上限 */
const DEFAULT_LIST_MAX_OBJECTS = 1_000
/** 默认每页列举条数 */
const DEFAULT_LIST_PAGE_SIZE = 100
/** cleanupOrphans 判定引用的并发上限：避免逐条串行 N+1，同时控制下游压力 */
const ORPHAN_CHECK_CONCURRENCY = 8

/** 签名 URL 中存储网关前缀被重复拼接的形态：服务端返回路径已含 /v1/storages，SDK 拼网关地址时又叠加一次 */
const DUPLICATED_STORAGE_PREFIX = /(\/v1\/storages)(?:\/v1\/storages)+(?=\/)/gu

/** 归一化 SDK 返回的签名 URL，折叠重复的 /v1/storages 前缀，避免网关按未匹配路由拒绝凭据 */
function normalizeSignedUrl(url: string): string {
    return url.replace(DUPLICATED_STORAGE_PREFIX, '$1')
}

/** 服务依赖端口：只需 raw.storage.from(bucket) 与 Bucket 管理 API */
export interface BucketStorageApp {
    readonly raw: CloudBaseApp['raw']
}

/** 服务配置 */
export interface BucketStorageServiceOptions {
    /** 目标桶 ID（Neo 环境 bucket） */
    readonly bucket: string
    /** 归属前缀（可选）：配置后所有对象路径必须位于该前缀目录下 */
    readonly prefix?: string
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
        throw new CloudBaseSdkError('STORAGE_INVALID_OPTION', 'validation', `${label}必须是正整数`)
    }
    return resolved
}

/** Bucket 存储服务 */
export class BucketStorageService {
    private readonly app: BucketStorageApp
    private readonly bucket: string
    private readonly prefix: string | undefined
    private fileClient: BucketFileApi | null = null

    constructor(app: BucketStorageApp, options: BucketStorageServiceOptions) {
        this.app = app
        this.bucket = options.bucket
        this.prefix = options.prefix === undefined ? undefined : normalizePrefix(options.prefix)
    }

    /** 取官方 Bucket 对象客户端（缓存同一实例，保证 throwOnError/setHeader 生效） */
    private files(): BucketFileApi {
        if (this.fileClient === null) {
            this.fileClient = this.app.raw.storage.from(this.bucket)
        }
        return this.fileClient
    }

    /** 解析对象路径：配置了 prefix 时必须位于前缀内，否则仅做基础路径校验 */
    private resolvePath(path: string): string {
        if (this.prefix === undefined) return assertObjectPath(path)
        return assertPathInPrefix(path, this.prefix)
    }

    /** 校验归一化前缀是否位于门面归属前缀内（等于或位于其下），配置 prefix 时生效 */
    private assertPrefixInScope(normalized: string): void {
        if (this.prefix === undefined) return
        if (normalized === this.prefix || normalized.startsWith(`${this.prefix}/`)) return
        throw new CloudBaseSdkError('STORAGE_PATH_FORBIDDEN', 'permission', '对象路径不在允许的归属前缀范围内')
    }

    /** 解析列举前缀：非空路径先做基础校验，配置 prefix 时再校验归属（允许省略、等于前缀或位于其下） */
    private resolveListPath(path: string | undefined): string | undefined {
        if (path === undefined || path.trim().length === 0) return this.prefix
        const normalized = normalizePrefix(path)
        this.assertPrefixInScope(normalized)
        return path
    }

    // ── 对象管理（参数与返回对齐官方 app.storage.from(bucket) 契约） ──

    /** 上传对象 */
    upload(path: string, body: BucketFileBody, options?: FileOptions): ReturnType<BucketFileApi['upload']> {
        return this.files().upload(this.resolvePath(path), body, options)
    }

    /** 覆盖更新对象 */
    update(path: string, body: BucketFileBody, options?: FileOptions): ReturnType<BucketFileApi['update']> {
        return this.files().update(this.resolvePath(path), body, options)
    }

    /** 下载对象（返回 thenable，默认 Blob，可 asStream 流式） */
    download(path: string, options?: DownloadOptions, parameters?: FetchParameters): ReturnType<BucketFileApi['download']> {
        return this.files().download(this.resolvePath(path), options, parameters)
    }

    /** 获取对象列表（游标分页，返回官方完整响应含 folders/objects/hasNext/nextCursor） */
    list(path?: string, options?: Parameters<BucketFileApi['list']>[1], parameters?: FetchParameters): ReturnType<BucketFileApi['list']> {
        return this.files().list(this.resolveListPath(path), options, parameters)
    }

    /** 删除对象（SDK 自动分批） */
    remove(paths: readonly string[]): ReturnType<BucketFileApi['remove']> {
        return this.files().remove(paths.map((path) => this.resolvePath(path)))
    }

    /** 复制对象（支持跨 Bucket） */
    copy(fromPath: string, toPath: string, options?: DestinationOptions): ReturnType<BucketFileApi['copy']> {
        return this.files().copy(this.resolvePath(fromPath), this.resolvePath(toPath), options)
    }

    /** 移动对象（复制到目标后删除源，支持跨 Bucket） */
    move(fromPath: string, toPath: string, options?: DestinationOptions): ReturnType<BucketFileApi['move']> {
        return this.files().move(this.resolvePath(fromPath), this.resolvePath(toPath), options)
    }

    /** 获取对象元信息 */
    info(path: string): ReturnType<BucketFileApi['info']> {
        return this.files().info(this.resolvePath(path))
    }

    /** 判断对象是否存在 */
    exists(path: string): ReturnType<BucketFileApi['exists']> {
        return this.files().exists(this.resolvePath(path))
    }

    /** 生成单个对象签名下载 URL（expiresIn 单位秒） */
    createSignedUrl(path: string, expiresIn: number, options?: SignedUrlOptions): ReturnType<BucketFileApi['createSignedUrl']> {
        return this.files().createSignedUrl(this.resolvePath(path), expiresIn, options).then((result) => {
            if (result.data === null) return result
            return { data: { fullSignedURL: normalizeSignedUrl(result.data.fullSignedURL) }, error: null }
        })
    }

    /** 批量生成对象签名下载 URL */
    createSignedUrls(paths: readonly string[], expiresIn: number, options?: SignedUrlOptions): ReturnType<BucketFileApi['createSignedUrls']> {
        return this.files().createSignedUrls(paths.map((path) => this.resolvePath(path)), expiresIn, options).then((result) => {
            if (result.data === null) return result
            return {
                data: result.data.map((item) => ({
                    ...item,
                    fullSignedURL: item.fullSignedURL === null ? null : normalizeSignedUrl(item.fullSignedURL),
                })),
                error: null,
            }
        })
    }

    /** 生成签名上传 URL（第一阶段），返回与 uploadToSignedUrl 配合的 token */
    createSignedUploadUrl(path: string, options?: { upsert?: boolean }): ReturnType<BucketFileApi['createSignedUploadUrl']> {
        return this.files().createSignedUploadUrl(this.resolvePath(path), options).then((result) => {
            if (result.data === null) return result
            return { data: { ...result.data, fullSignedURL: normalizeSignedUrl(result.data.fullSignedURL) }, error: null }
        })
    }

    /** 凭签名 token 上传对象（第二阶段，无需登录态） */
    uploadToSignedUrl(path: string, token: string, body: BucketFileBody, options?: FileOptions): ReturnType<BucketFileApi['uploadToSignedUrl']> {
        return this.files().uploadToSignedUrl(this.resolvePath(path), token, body, options)
    }

    /** 获取 public bucket 对象的公开访问 URL（同步，不发请求） */
    getPublicUrl(path: string, options?: PublicUrlOptions): { data: { publicUrl: string } } {
        return this.files().getPublicUrl(this.resolvePath(path), options)
    }

    /** 启用错误抛出模式：作用于已缓存的官方客户端并返回门面自身以支持链式调用 */
    throwOnError(): BucketStorageService {
        this.fileClient = this.files().throwOnError()
        return this
    }

    /** 设置自定义请求头：作用于已缓存的官方客户端并返回门面自身以支持链式调用 */
    setHeader(name: string, value: string): BucketStorageService {
        this.fileClient = this.files().setHeader(name, value)
        return this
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
        this.assertPrefixInScope(prefix)
        const maxObjects = readPositiveInteger(options?.maxObjects, DEFAULT_LIST_MAX_OBJECTS, 'maxObjects ')
        const pageSize = readPositiveInteger(options?.pageSize, DEFAULT_LIST_PAGE_SIZE, 'pageSize ')
        const listPrefix = `${prefix}/`
        const paths: string[] = []
        const seen = new Set<string>()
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
            const page = result.data
            for (const entry of page.objects) {
                if (typeof entry.name !== 'string' || entry.name.length === 0) {
                    throw new CloudBaseSdkError('STORAGE_RESPONSE_INVALID', 'storage', '列举对象响应缺少对象路径')
                }
                const objectPath = assertPathInPrefix(entry.name, prefix)
                if (!seen.has(objectPath)) {
                    seen.add(objectPath)
                    paths.push(objectPath)
                }
                if (paths.length >= maxObjects && page.hasNext === true) return { paths, isTruncated: true }
            }
            if (page.hasNext !== true) return { paths, isTruncated: false }
            if (typeof page.nextCursor !== 'string' || page.nextCursor.length === 0) {
                throw new CloudBaseSdkError('STORAGE_RESPONSE_INVALID', 'storage', '列举对象响应缺少 nextCursor')
            }
            if (page.nextCursor === cursor) throw new CloudBaseSdkError('STORAGE_RESPONSE_INVALID', 'storage', '列举对象游标未推进')
            cursor = page.nextCursor
        }
    }

    /**
     * 孤儿对象清理：扫描前缀下对象，经 isReferenced 判定未引用者后批量删除。
     * isReferenced 抛错时直接上抛且不执行删除；dryRun 只返回待删清单；
     * deleted 以官方 remove 返回的实际删除对象为准，不把部分失败的路径计入。
     */
    async cleanupOrphans(options: OrphanCleanupOptions): Promise<OrphanCleanupResult> {
        const listed = await this.listPaths(options.prefix, {
            ...(options.maxObjects === undefined ? {} : { maxObjects: options.maxObjects }),
            ...(options.pageSize === undefined ? {} : { pageSize: options.pageSize }),
        })
        // 有界并发判定引用状态：按窗口并行，结果按下标归并，保持与列举顺序一致
        const isOrphan: boolean[] = new Array(listed.paths.length)
        for (let start = 0; start < listed.paths.length; start += ORPHAN_CHECK_CONCURRENCY) {
            const window = listed.paths.slice(start, start + ORPHAN_CHECK_CONCURRENCY)
            const flags = await Promise.all(window.map((path) => Promise.resolve(options.isReferenced(path))))
            flags.forEach((referenced, offset) => {
                isOrphan[start + offset] = !referenced
            })
        }
        const orphans = listed.paths.filter((_path, index) => isOrphan[index] === true)
        const removed = options.dryRun === true || orphans.length === 0
            ? null
            : await this.files().remove(orphans.map((path) => this.resolvePath(path)))
        if (removed && removed.data === null) throw removed.error
        // 以官方 remove 返回的实际删除对象为准，避免部分成功时把未删除路径计入 deleted
        const deletedNames = new Set(removed?.data.map((item) => item.name) ?? [])
        const deleted = orphans.filter((path) => deletedNames.has(path))
        return { scanned: listed.paths.length, orphans, deleted, isTruncated: listed.isTruncated }
    }
}
