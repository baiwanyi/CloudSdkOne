/**
 * 指数退避重试：仅对网络与系统类瞬时错误自动重试，写操作由调用方决定是否开启。
 * 复用约定：错误分类与归一复用 errors.ts 的 CloudBaseSdkError / isRetryable 口径；
 * 本模块只编排「执行 → 判定 → 退避 → 重试」，不感知任何业务能力。
 * 关键约束：重试耗尽后统一抛出 CloudBaseSdkError，避免底层错误原文外泄；
 * 退避上限受 maxDelayMs 约束，重试次数由 maxRetries 明确封顶。
 */
import { CloudBaseSdkError, NETWORK_ERROR_CODES } from './errors'
import { isRecord } from './guards'

/** 重试次数硬上限：防止误配超大 maxRetries 导致单次请求长时间占用执行资源 */
const MAX_RETRIES_LIMIT = 10

/** 判断错误是否值得重试：仅网络/系统类与常见连接错误 */
export function isRetryable(error: unknown): boolean {
    if (CloudBaseSdkError.is(error)) {
        return error.category === 'network' || error.category === 'system'
    }
    const record = isRecord(error) ? error : null
    const code = error instanceof Error
        ? (error as NodeJS.ErrnoException).code
        : record?.['code'] ?? record?.['errorCode'] ?? record?.['errCode']
    if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) return true
    const rawMessage = error instanceof Error
        ? error.message
        : record?.['message']
    const message = typeof rawMessage === 'string' ? rawMessage.toLowerCase() : ''
    return message.includes('timeout') || message.includes('econnreset') || message.includes('socket hang up')
}

/** 指数退避重试选项 */
export interface RetryOptions {
    maxRetries?: number
    initialDelayMs?: number
    maxDelayMs?: number
    shouldRetry?: (error: unknown) => boolean
    /** 重试总时限，超时后不再发起新尝试 */
    totalTimeoutMs?: number
    /** 取消信号，触发后停止重试并把取消原因归一为错误 */
    signal?: AbortSignal
}

/** 调用判定函数并吞掉其自身异常，避免绕过统一错误归一 */
function safeShouldRetry(shouldRetry: (error: unknown) => boolean, error: unknown): boolean {
    try {
        return shouldRetry(error)
    } catch {
        return false
    }
}

/** 判断信号是否已中止，独立的函数形态避免控制流收窄影响重试循环内的复查 */
function isAborted(signal: AbortSignal | undefined): boolean {
    return signal !== undefined && signal.aborted
}

/** 把取消信号归一为 SDK 错误，reason 沿用调用方传入值 */
function abortError(signal: AbortSignal): CloudBaseSdkError {
    return CloudBaseSdkError.from(signal.reason)
}

/** 可取消的等待：signal 触发时立即清除定时器并拒绝，不等退避结束 */
async function cancellableDelay(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) throw abortError(signal)
    if (ms <= 0) return
    await new Promise<void>((resolve, reject) => {
        let onAbort: (() => void) | undefined
        const timer = setTimeout(() => {
            if (signal !== undefined && onAbort !== undefined) signal.removeEventListener('abort', onAbort)
            resolve()
        }, ms)
        if (signal !== undefined) {
            onAbort = (): void => {
                clearTimeout(timer)
                reject(abortError(signal))
            }
            signal.addEventListener('abort', onAbort, { once: true })
            // 注册监听期间可能已发生 abort，补查一次避免漏判
            if (signal.aborted) {
                clearTimeout(timer)
                signal.removeEventListener('abort', onAbort)
                reject(abortError(signal))
            }
        }
    })
}

/**
 * 给单次尝试附加总时限与取消信号：任一触发都立即拒绝调用方的等待。
 * 底层 Promise 可能仍在运行，但不会阻塞重试编排返回。
 */
async function withDeadline<T>(promise: Promise<T>, timeoutMs: number | undefined, signal?: AbortSignal): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    try {
        return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
                if (timeoutMs !== undefined) {
                    timer = setTimeout(() => {
                        reject(new CloudBaseSdkError('RETRY_TIMEOUT', 'system', '重试总超时'))
                    }, timeoutMs)
                }
                if (signal !== undefined) {
                    onAbort = (): void => reject(abortError(signal))
                    signal.addEventListener('abort', onAbort, { once: true })
                    // 注册监听期间可能已发生 abort，补查一次避免漏判
                    if (signal.aborted) reject(abortError(signal))
                }
            }),
        ])
    } finally {
        if (timer !== undefined) clearTimeout(timer)
        if (signal !== undefined && onAbort !== undefined) signal.removeEventListener('abort', onAbort)
    }
}

/** 归一化后的重试策略 */
interface NormalizedRetryOptions {
    maxRetries: number
    initialDelayMs: number
    maxDelayMs: number
    shouldRetry: (error: unknown) => boolean
    deadline: number
    signal?: AbortSignal
}

/** 归一化重试选项：非有限值回退默认值，deadline 为绝对时间戳 */
function normalizeRetryOptions(options?: RetryOptions): NormalizedRetryOptions {
    const requestedRetries = options?.maxRetries ?? 3
    const maxRetries = Number.isFinite(requestedRetries)
        ? Math.min(MAX_RETRIES_LIMIT, Math.max(0, Math.floor(requestedRetries)))
        : 3
    const requestedInitial = options?.initialDelayMs ?? 200
    const initialDelayMs = Number.isFinite(requestedInitial) ? Math.max(0, requestedInitial) : 200
    const requestedMax = options?.maxDelayMs ?? 10000
    const maxDelayMs = Number.isFinite(requestedMax) ? Math.max(initialDelayMs, requestedMax) : 10000
    const requestedTimeout = options?.totalTimeoutMs
    const totalTimeoutMs = requestedTimeout !== undefined && Number.isFinite(requestedTimeout)
        ? Math.max(0, requestedTimeout)
        : undefined
    return {
        maxRetries,
        initialDelayMs,
        maxDelayMs,
        shouldRetry: options?.shouldRetry ?? isRetryable,
        deadline: totalTimeoutMs === undefined ? Number.POSITIVE_INFINITY : Date.now() + totalTimeoutMs,
        signal: options?.signal,
    }
}

/**
 * 指数退避重试包装器。
 * @param fn 需重试的异步函数
 * @param options 重试策略（默认最多重试 3 次、共 4 次尝试，仅网络/系统类错误）
 * @returns 函数执行结果；重试耗尽后抛出最后一次错误（统一为 CloudBaseSdkError）
 */
export async function withRetry<T>(fn: () => Promise<T>, options?: RetryOptions): Promise<T> {
    const { maxRetries, initialDelayMs, maxDelayMs, shouldRetry, deadline, signal } = normalizeRetryOptions(options)
    let lastError: unknown = new CloudBaseSdkError('RETRY_TIMEOUT', 'system', '重试总超时')

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        if (signal?.aborted === true) throw CloudBaseSdkError.from(signal.reason)
        try {
            const remaining = deadline - Date.now()
            if (remaining <= 0) throw lastError
            return await withDeadline(
                fn(),
                deadline === Number.POSITIVE_INFINITY ? undefined : remaining,
                signal,
            )
        } catch (error) {
            lastError = error
            if (isAborted(signal)) throw abortError(signal as AbortSignal)
            if (attempt === maxRetries || Date.now() >= deadline) break
            if (!safeShouldRetry(shouldRetry, error)) break
            const ceiling = Math.min(initialDelayMs * 2 ** attempt, maxDelayMs)
            const delay = Math.round(Math.random() * ceiling)
            await cancellableDelay(Math.min(delay, Math.max(0, deadline - Date.now())), signal)
        }
    }
    throw CloudBaseSdkError.from(lastError)
}
