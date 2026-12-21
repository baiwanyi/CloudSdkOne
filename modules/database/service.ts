/**
 * 数据库服务门面：持有底层 database 实例，提供集合入口、操作符工厂与事务入口。
 * 复用约定：链式句柄经独立文件实现，本文件只做实例持有与顶层能力分发。
 * 关键约束：写操作不自动重试；事务上下文仅在回调内有效；参数校验统一走 guard；
 * 官方已废弃的 collection.watch() 需额外安装 @cloudbase/realtime 并注册，本包不封装该能力。
 */
import { call, toChain } from './chain'
import { CollectionHandle } from './collection-handle'
import { validateCollectionName } from './guard'
import { TransactionScope } from './transaction-scope'
import type { CloudBaseApp } from '../../core'
import type { DatabaseConfig } from '../../types'
import type {
    GeoIntersectsOptions, GeoNearOptions, GeoWithinOptions,
    QueryOperator, UpdateOperator,
} from '../../types'
import type { Chain } from './chain'
import { CloudBaseSdkError, isFunction, isRecord } from '../../core'

/** 正则表达式最大长度：防止用户可控 pattern 触发服务端灾难性回溯 */
const MAX_REGEXP_PATTERN_LENGTH = 512

/** 事务冲突重试次数硬上限：防止超大 times 放大写冲突与锁竞争 */
const MAX_TRANSACTION_TIMES = 10

/** 数据库服务门面 */
export class DatabaseService {
    private readonly app: CloudBaseApp
    private readonly config: DatabaseConfig | undefined
    private databaseChain: Chain | null = null

    constructor(app: CloudBaseApp, config?: DatabaseConfig) {
        this.app = app
        this.config = config
    }

    /** 获取底层数据库实例，惰性缓存避免重复构造；配置在首次访问时传给官方 database(config) */
    get raw(): Chain {
        if (this.databaseChain === null) {
            const database = this.config === undefined
                ? this.app.raw.database()
                : this.app.raw.database(this.config)
            this.databaseChain = toChain(database, 'database')
        }
        return this.databaseChain
    }

    /** 获取集合引用 */
    collection(name: string): CollectionHandle {
        validateCollectionName(name)
        return new CollectionHandle(toChain(call(this.raw, 'collection', name), 'collection'))
    }

    /** 创建集合（已存在时由底层报错） */
    async createCollection(name: string): Promise<void> {
        validateCollectionName(name)
        if (!isFunction(this.raw['createCollection'])) {
            throw new CloudBaseSdkError('DB_CREATE_COLLECTION_UNAVAILABLE', 'database', '当前 SDK 不支持 createCollection')
        }
        await Promise.resolve(call(this.raw, 'createCollection', name))
    }

    /** 生成查询比较操作符（eq/neq/lt/lte/gt/gte） */
    compare(operator: QueryOperator, value: unknown): unknown {
        return this.invokeCommand(operator, [value])
    }

    /** 生成字段更新操作符（inc/mul/push/pull/remove/set） */
    fieldUpdate(operator: UpdateOperator, value?: unknown): unknown {
        return this.invokeCommand(operator, value === undefined ? [] : [value])
    }

    /** 获取命令操作符工厂 */
    command(): Chain {
        const command = this.raw['command']
        if (!isRecord(command)) {
            throw new CloudBaseSdkError('DB_COMMAND_UNAVAILABLE', 'database', '当前 SDK 不支持 command 操作符')
        }
        return command
    }

    /** 在 command 工厂上调用操作符，缺失时给出明确错误 */
    private invokeCommand(operator: string, args: unknown[]): unknown {
        const command = this.command()
        const fn = command[operator]
        if (!isFunction(fn)) {
            throw new CloudBaseSdkError(
                `DB_COMMAND_NOT_SUPPORTED:${operator}`,
                'database',
                `当前 SDK 不支持 command.${operator}`,
            )
        }
        return Reflect.apply(fn, command, args)
    }

    /** 获取正则操作符：对齐官方 db.RegExp({ regexp, options }) 入参 */
    regexp(params: { regexp: string; options?: string }): unknown {
        if (!isRecord(params) || typeof params.regexp !== 'string' || params.regexp.length === 0 || params.regexp.length > MAX_REGEXP_PATTERN_LENGTH) {
            throw new CloudBaseSdkError(
                'DB_REGEXP_INVALID', 'database',
                `正则表达式长度必须在 1-${String(MAX_REGEXP_PATTERN_LENGTH)} 之间`,
            )
        }
        const raw = this.raw
        const regexp = raw['RegExp']
        if (!isFunction(regexp)) {
            throw new CloudBaseSdkError('DB_REGEXP_UNAVAILABLE', 'database', '当前 SDK 不支持 RegExp 操作符')
        }
        const options = params.options
        return Reflect.apply(regexp, raw, [{ regexp: params.regexp, ...(options ? { options } : {}) }])
    }

    /** 获取服务端时间操作符：对齐官方 db.serverDate(options?: { offset?: number }) 入参 */
    serverDate(options?: { offset?: number }): unknown {
        const raw = this.raw
        const serverDate = raw['serverDate']
        if (!isFunction(serverDate)) {
            throw new CloudBaseSdkError('DB_SERVERDATE_UNAVAILABLE', 'database', '当前 SDK 不支持 serverDate 操作符')
        }
        return Reflect.apply(serverDate, raw, [options])
    }

    /** 获取官方 Geo 构造器（Point/LineString/Polygon/MultiPoint/MultiLineString/MultiPolygon） */
    get geo(): Chain {
        const geo = this.raw['Geo']
        if (!isRecord(geo)) {
            throw new CloudBaseSdkError('DB_GEO_UNAVAILABLE', 'database', '当前 SDK 不支持 Geo 类型')
        }
        return geo
    }

    /** 附近查询操作符（按距离排序） */
    geoNear(options: GeoNearOptions): unknown {
        return this.invokeCommand('geoNear', [options])
    }

    /** 区域查询操作符 */
    geoWithin(options: GeoWithinOptions): unknown {
        return this.invokeCommand('geoWithin', [options])
    }

    /** 相交查询操作符 */
    geoIntersects(options: GeoIntersectsOptions): unknown {
        return this.invokeCommand('geoIntersects', [options])
    }

    /**
     * 执行事务：回调内通过 TransactionScope 操作集合。
     * times 为事务冲突重试次数（位置参数，对齐官方文档），默认 3，须为非负整数。
     */
    async runTransaction<T>(
        handler: (transaction: TransactionScope) => Promise<T>,
        times?: number,
    ): Promise<T> {
        const raw = this.raw
        const runTransaction = raw['runTransaction']
        if (!isFunction(runTransaction)) {
            throw new CloudBaseSdkError('DB_TRANSACTION_UNAVAILABLE', 'database', '当前 SDK 不支持 runTransaction')
        }
        const retryTimes = times ?? 3
        if (!Number.isInteger(retryTimes) || retryTimes < 0) {
            throw new CloudBaseSdkError('DB_TRANSACTION_INVALID', 'database', '事务重试次数必须为非负整数')
        }
        if (retryTimes > MAX_TRANSACTION_TIMES) {
            throw new CloudBaseSdkError(
                'DB_TRANSACTION_INVALID', 'database',
                `事务重试次数不得超过 ${String(MAX_TRANSACTION_TIMES)}`,
            )
        }
        const wrapped = async (transaction: unknown): Promise<T> => {
            const scope = new TransactionScope(toChain(transaction, 'transaction'))
            try {
                return await handler(scope)
            } finally {
                scope.invalidate()
            }
        }
        const result: unknown = await Promise.resolve(Reflect.apply(runTransaction, raw, [wrapped, retryTimes]))
        return result as T
    }
}
