/**
 * 云存储门面公共类型：从官方 app.storage.from(bucket) 的真实方法推导参数与返回类型。
 * 复用约定：不自建 FileBody/ObjectInfo 等副本，统一复用官方类型推导，避免契约漂移。
 * 关键约束：门面返回官方 { data, error } 结构，归属前缀校验在 path.ts 收口。
 */
import type { SdkApp } from '../../core'

/** 官方 Bucket 对象客户端（app.storage.from(bucketId) 返回值） */
export type BucketFileApi = ReturnType<SdkApp['storage']['from']>

/** 官方上传内容类型 */
export type BucketFileBody = Parameters<BucketFileApi['upload']>[1]

/** 官方上传选项 */
export type FileOptions = NonNullable<Parameters<BucketFileApi['upload']>[2]>

/** 官方下载选项 */
export type DownloadOptions = NonNullable<Parameters<BucketFileApi['download']>[1]>

/** 官方请求控制参数 */
export type FetchParameters = NonNullable<Parameters<BucketFileApi['download']>[2]>

/** 官方签名 URL 选项 */
export type SignedUrlOptions = NonNullable<Parameters<BucketFileApi['createSignedUrl']>[2]>

/** 官方公开 URL 选项 */
export type PublicUrlOptions = NonNullable<Parameters<BucketFileApi['getPublicUrl']>[1]>

/** 官方目标位置选项（copy/move） */
export type DestinationOptions = NonNullable<Parameters<BucketFileApi['copy']>[2]>

/** 官方对象信息 */
export type ObjectInfo = Awaited<ReturnType<BucketFileApi['info']>> extends infer R
    ? R extends { data: infer D; error: null } ? NonNullable<D> : never
    : never

/** 官方上传结果 */
export type UploadResult = Awaited<ReturnType<BucketFileApi['upload']>> extends infer R
    ? R extends { data: infer D; error: null } ? NonNullable<D> : never
    : never

/** 官方完整对象信息（remove 返回项） */
export type FullObject = Awaited<ReturnType<BucketFileApi['remove']>> extends infer R
    ? R extends { data: Array<infer D>; error: null } ? D : never
    : never

/** 官方列表响应 */
export type ListObjectsResponse = Awaited<ReturnType<BucketFileApi['list']>> extends infer R
    ? R extends { data: infer D; error: null } ? NonNullable<D> : never
    : never

/** 官方 Bucket 资源 */
export type Bucket = Awaited<ReturnType<SdkApp['storage']['listBuckets']>> extends infer R
    ? R extends { data: Array<infer D>; error: null } ? D : never
    : never

/** 官方 Bucket 返回结构 */
export type BucketResult<T> = { data: T; error: null } | { data: null; error: unknown }
