/**
 * SDK 存储适配：按环境 ID 命名空间隔离，符合官方 SimpleStorage 的异步/同步双形态契约。
 * 复用约定：CloudBaseApp 通过 createPersistentStorage 按 persistence 选择持久化介质，禁止各处自行持有全局 Map。
 * 关键约束：persistence='none' 或非浏览器环境使用内存存储，local/session 模式使用对应 Web Storage 以维持刷新后的登录态；clearAllMemoryStorage 仅清理内存存储。
 */
import type { MemoryStorage } from './init-options'

/** Web Storage 最小契约：不依赖 DOM lib 即可在浏览器环境持久化登录态 */
interface WebStorage {
    readonly length: number
    key: (index: number) => string | null
    getItem: (key: string) => string | null
    setItem: (key: string, value: string) => void
    removeItem: (key: string) => void
}

/** 全局凭证存储：键为 `${env}\u0000${key}`，按环境隔离 */
const memoryStore = new Map<string, string>()

/** 构造符合官方 SimpleStorage 契约的内存存储 */
export function createMemoryStorage(env: string): MemoryStorage {
    const scopedKey = (key: string): string => `${env}\u0000${key}`
    return {
        mode: 'sync',
        getItem: (key: string): Promise<string | null> => Promise.resolve(memoryStore.get(scopedKey(key)) ?? null),
        setItem: (key: string, value: string): Promise<void> => {
            memoryStore.set(scopedKey(key), value)
            return Promise.resolve()
        },
        removeItem: (key: string): Promise<void> => {
            memoryStore.delete(scopedKey(key))
            return Promise.resolve()
        },
        clear: (): void => {
            const prefix = `${env}\u0000`
            for (const key of memoryStore.keys()) {
                if (key.startsWith(prefix)) memoryStore.delete(key)
            }
        },
        getItemSync: (key: string): string | null => memoryStore.get(scopedKey(key)) ?? null,
        setItemSync: (key: string, value: string): void => {
            memoryStore.set(scopedKey(key), value)
        },
        removeItemSync: (key: string): void => {
            memoryStore.delete(scopedKey(key))
        },
    }
}

/** 按持久化策略构造 SDK 存储：浏览器 local/session 模式使用 Web Storage，其余使用内存存储 */
export function createPersistentStorage(
    persistence: 'local' | 'session' | 'none',
    env: string,
): MemoryStorage {
    const browser = Reflect.get(globalThis, 'window') as
        | { localStorage: WebStorage; sessionStorage: WebStorage }
        | undefined
    if (persistence === 'none' || browser === undefined) {
        return createMemoryStorage(env)
    }
    const source = persistence === 'session' ? browser.sessionStorage : browser.localStorage
    const scopedKey = (key: string): string => `${env}\u0000${key}`
    return {
        mode: 'sync',
        getItem: (key: string): Promise<string | null> => Promise.resolve(source.getItem(scopedKey(key))),
        setItem: (key: string, value: string): Promise<void> => {
            source.setItem(scopedKey(key), value)
            return Promise.resolve()
        },
        removeItem: (key: string): Promise<void> => {
            source.removeItem(scopedKey(key))
            return Promise.resolve()
        },
        clear: (): void => {
            const prefix = `${env}\u0000`
            const keys: string[] = []
            for (let i = 0; i < source.length; i++) {
                const key = source.key(i)
                if (key !== null && key.startsWith(prefix)) keys.push(key)
            }
            keys.forEach((key) => source.removeItem(key))
        },
        getItemSync: (key: string): string | null => source.getItem(scopedKey(key)),
        setItemSync: (key: string, value: string): void => source.setItem(scopedKey(key), value),
        removeItemSync: (key: string): void => source.removeItem(scopedKey(key)),
    }
}

/** 清空全部环境的内存凭证：仅供 CloudBaseApp.clearAll() 在实例销毁后调用 */
export function clearAllMemoryStorage(): void {
    memoryStore.clear()
}
