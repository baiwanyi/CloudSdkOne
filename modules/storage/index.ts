/**
 * 云存储模块统一出口：基于官方 v4 app.storage.from(bucket) 的完整 Bucket 门面。
 * 复用约定：对象与 Bucket 管理直接复用官方 { data, error } 契约；路径归属校验在 path.ts 收口。
 * 关键约束：对象路径必须位于调用方声明的归属前缀内；权限最终由 storage.objects 的 RLS 裁决。
 */
export { BucketStorageService } from './bucket-service'
export type {
    BucketStorageApp, BucketStorageServiceOptions, StoragePathScope,
    BucketSignedUrlOptions, BucketBatchSignedUrlOptions,
    BucketListOptions, BucketListResult, OrphanCleanupOptions, OrphanCleanupResult,
} from './bucket-service'
export { assertObjectPath, assertPathInPrefix, normalizePrefix } from './path'
export type {
    BucketFileApi, BucketFileBody, FileOptions, DownloadOptions, FetchParameters,
    SignedUrlOptions, PublicUrlOptions, DestinationOptions, ObjectInfo,
    UploadResult, FullObject, ListObjectsResponse, Bucket, BucketResult,
} from './types'
