/**
 * PostgREST 查询构建器：以不可变状态累积过滤器/修饰符，统一生成参数化 SQL 并归一响应。
 * 复用约定：select/insert/update/upsert/delete/rpc 共用同一执行骨架，过滤器编译复用 filters.ts，
 * 投影编译复用 select.ts；构建器实现 PromiseLike，await 时执行并产出 { data, error }。
 * 关键约束：所有值经 $n 占位符绑定，表名/列名经白名单转义；limit/offset 与冲突列严格校验，
 * 禁止把外部字符串拼进 SQL；update/delete 必须带过滤器；upsert 不支持过滤器且每行须含冲突列，
 * 未指定 onConflict 时按主键冲突更新；select/maybeSingle 在结果层校验行数，head/count 走独立计数分支；
 * 关联外键缺失时从系统目录懒加载。
 */

import { compileFilters, createFilterContext } from './filters'
import { collectEmbedTables, compileSelect, parseSelect, resolveRelation } from './select'
import type { PgQueryResult, PgRow } from '../types'
import type { PgEmbedMatch, PgFilterContextImpl } from './filters'
import type { PgEmbedModifier, PgEmbedOrder, PgPostgrestRelation, PgPostgrestRelationMap, PgRelationLoader, PgSelectNode } from './select'
import type {
    PgFilterSpec, PgOrderOptions, PgOrderSpec, PgOverrideTypesOptions, PgPostgrestExecutor,
    PgPostgrestError, PgPostgrestQuery, PgPostgrestResponse, PgReferencedOptions, PgTextSearchOptions,
} from './types'
import { isRecord } from '../../../core/guards'
import { escapeIdentifier } from '../sql'

/** 操作类型：决定 SQL 生成骨架 */
type PgOperation = 'select' | 'insert' | 'update' | 'upsert' | 'delete' | 'rpc'

/** 嵌入关联分页配置 */
interface PgEmbedLimit {
    readonly table: string
    readonly limit?: number
    readonly offset?: number
}

/** 构建器不可变状态 */
interface PgQueryState {
    readonly operation: PgOperation
    readonly table: string
    readonly columns: string | undefined
    readonly values: Record<string, unknown> | readonly Record<string, unknown>[] | undefined
    readonly filters: readonly PgFilterSpec[]
    readonly orders: readonly PgOrderSpec[]
    readonly limit: number | undefined
    readonly offset: number | undefined
    readonly embedLimits: readonly PgEmbedLimit[]
    readonly singleMode: 'none' | 'single' | 'maybeSingle'
    readonly count: 'exact' | undefined
    readonly head: boolean
    readonly signal: AbortSignal | undefined
    readonly onConflict: string | undefined
    readonly ignoreDuplicates: boolean
    readonly rpcParams: Record<string, unknown> | undefined
    readonly rpcHead: boolean
    readonly rpcCount: 'exact' | 'planned' | 'estimated' | undefined
}

/** 初始状态：所有可选字段留空 */
function createState(operation: PgOperation, table: string): PgQueryState {
    return {
        operation,
        table,
        columns: undefined,
        values: undefined,
        filters: [],
        orders: [],
        limit: undefined,
        offset: undefined,
        embedLimits: [],
        singleMode: 'none',
        count: undefined,
        head: false,
        signal: undefined,
        onConflict: undefined,
        ignoreDuplicates: false,
        rpcParams: undefined,
        rpcHead: false,
        rpcCount: undefined,
    }
}

/** 克隆状态并覆盖部分字段 */
function withState(state: PgQueryState, patch: Partial<PgQueryState>): PgQueryState {
    return { ...state, ...patch }
}

/** 把未知行数据收窄为调用方声明的 DTO：泛型边界处的类型擦除，由调用方保证 T 与行形状一致 */
function toData<T>(value: unknown): T {
    return value as T
}

/** 错误归一：底层异常转为 PostgREST 风格错误负载，保留 details/hint */
function toError(error: unknown): PgPostgrestError {
    if (isRecord(error)) {
        const code = error['code']
        const message = error['message']
        const details = error['details']
        const hint = error['hint']
        return {
            message: typeof message === 'string' ? message : '未知错误',
            ...(typeof code === 'string' ? { code } : {}),
            ...(typeof details === 'string' ? { details } : {}),
            ...(typeof hint === 'string' ? { hint } : {}),
        }
    }
    return { message: typeof error === 'string' ? error : '未知错误' }
}

/** 校验非负整数：NaN/负数/非整数直接拒绝 */
function assertNonNegative(value: number, label: string): void {
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new Error(`${label} 必须为非负整数`)
    }
}

/** 校验列名列表：逗号分隔且每项为合法标识符 */
function assertConflictColumns(columns: string): string[] {
    const parts = columns.split(',').map((item) => item.trim()).filter((item) => item.length > 0)
    if (parts.length === 0) throw new Error('onConflict 必须指定冲突列')
    parts.forEach((part) => escapeIdentifier(part))
    return parts
}

/** 解析 order("alias(column)") 形式的嵌入列排序 */
function parseEmbedOrderTarget(column: string): { referencedTable: string; column: string } | undefined {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\)$/u.exec(column.trim())
    if (match === null) return undefined
    const table = match[1]
    const inner = match[2]
    if (table === undefined || inner === undefined) return undefined
    return { referencedTable: table, column: inner }
}

/** 合并嵌入关联的分页配置（同一引用表多次 limit/range 时最后配置生效） */
function mergeEmbedLimit(limits: readonly PgEmbedLimit[], table: string, patch: { limit?: number; offset?: number }): PgEmbedLimit[] {
    const next: PgEmbedLimit[] = []
    let isMatched = false
    for (const item of limits) {
        if (item.table !== table) {
            next.push(item)
            continue
        }
        isMatched = true
        next.push({
            table,
            ...(patch.limit !== undefined || item.limit !== undefined ? { limit: patch.limit ?? item.limit } : {}),
            ...(patch.offset !== undefined || item.offset !== undefined ? { offset: patch.offset ?? item.offset } : {}),
        })
    }
    if (!isMatched) next.push({ table, ...patch })
    return next
}

/** 查找顶层嵌入节点：按别名优先、表名次之匹配 */
function findEmbedNode(nodes: readonly PgSelectNode[], ref: string): Extract<PgSelectNode, { kind: 'embed' }> | undefined {
    let byTable: Extract<PgSelectNode, { kind: 'embed' }> | undefined
    for (const node of nodes) {
        if (node.kind !== 'embed') continue
        if (node.alias === ref) return node
        if (node.alias === undefined && node.table === ref) return node
        if (node.table === ref && byTable === undefined) byTable = node
    }
    return byTable
}

/** 合并懒加载关系与调用方注入关系（注入关系优先，相同约束去重） */
function mergeRelations(loaded: PgPostgrestRelationMap, initial: PgPostgrestRelationMap | undefined): PgPostgrestRelationMap {
    const merged: Record<string, PgPostgrestRelation[]> = {}
    for (const [table, relation] of Object.entries(loaded)) {
        merged[table] = Array.isArray(relation) ? [...relation] : [relation]
    }
    if (initial !== undefined) {
        for (const [table, relation] of Object.entries(initial)) {
            const initialItems = Array.isArray(relation) ? [...relation] : [relation]
            const loadedItems = merged[table] ?? []
            merged[table] = [
                ...initialItems,
                ...loadedItems.filter((item) => !initialItems.some((own) => (
                    item.foreignKey === own.foreignKey && item.parentTable === own.parentTable
                ))),
            ]
        }
    }
    return merged
}

/** 构造构建器实例：封装查询状态与执行依赖 */
export class PgPostgrestBuilder<T> implements PgPostgrestQuery<T> {
    private readonly executor: PgPostgrestExecutor
    private readonly relations: PgPostgrestRelationMap | undefined
    private readonly loader: PgRelationLoader | undefined
    private readonly state: PgQueryState

    constructor(executor: PgPostgrestExecutor, state: PgQueryState, relations?: PgPostgrestRelationMap, loader?: PgRelationLoader) {
        this.executor = executor
        this.state = state
        this.relations = relations
        this.loader = loader
    }

    /** 创建不同操作类型的构建器 */
    static create<T>(
        executor: PgPostgrestExecutor,
        operation: PgOperation,
        table: string,
        relations?: PgPostgrestRelationMap,
        loader?: PgRelationLoader,
    ): PgPostgrestBuilder<T> {
        return new PgPostgrestBuilder<T>(executor, createState(operation, table), relations, loader)
    }

    /** 注入投影列（select 查询列或写操作的 returning 列） */
    withColumns(columns: string | undefined): PgPostgrestBuilder<T> {
        return this.derive({ columns })
    }

    /** 注入写入值（insert/update/upsert） */
    withValues(values: Record<string, unknown> | readonly Record<string, unknown>[]): PgPostgrestBuilder<T> {
        return this.derive({ values })
    }

    /** 注入计数选项 */
    withCount(count: 'exact' | undefined, head = false): PgPostgrestBuilder<T> {
        return this.derive({ count, head })
    }

    /** 注入 RPC 参数与选项 */
    withRpc(params: Record<string, unknown> | undefined, options: { head?: boolean; count?: 'exact' | 'planned' | 'estimated' } | undefined): PgPostgrestBuilder<T> {
        return this.derive({
            rpcParams: params,
            rpcHead: options?.head === true,
            rpcCount: options?.count,
        })
    }

    /** 注入 upsert 选项 */
    withUpsert(onConflict: string | undefined, ignoreDuplicates: boolean): PgPostgrestBuilder<T> {
        return this.derive({ onConflict, ignoreDuplicates })
    }

    /** 以覆盖状态派生新构建器 */
    private derive<TNext>(patch: Partial<PgQueryState>): PgPostgrestBuilder<TNext> {
        return new PgPostgrestBuilder<TNext>(this.executor, withState(this.state, patch), this.relations, this.loader)
    }

    private addFilter(spec: PgFilterSpec): PgPostgrestBuilder<T> {
        return this.derive({ filters: [...this.state.filters, spec] })
    }

    select(columns?: string): PgPostgrestBuilder<T> {
        return this.derive({ columns })
    }

    eq(column: string, value: unknown): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'eq', value }) }
    neq(column: string, value: unknown): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'neq', value }) }
    gt(column: string, value: unknown): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'gt', value }) }
    gte(column: string, value: unknown): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'gte', value }) }
    lt(column: string, value: unknown): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'lt', value }) }
    lte(column: string, value: unknown): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'lte', value }) }
    like(column: string, pattern: string): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'like', value: pattern }) }
    ilike(column: string, pattern: string): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'ilike', value: pattern }) }
    is(column: string, value: unknown): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'is', value }) }
    in(column: string, values: readonly unknown[]): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'in', value: values }) }
    contains(column: string, value: readonly unknown[] | Record<string, unknown>): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'contains', value }) }
    containedBy(column: string, value: readonly unknown[] | Record<string, unknown>): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'containedBy', value }) }
    overlaps(column: string, value: readonly unknown[] | string): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'overlaps', value }) }
    textSearch(column: string, query: string, options?: PgTextSearchOptions): PgPostgrestBuilder<T> {
        return this.addFilter({ kind: 'simple', column, operator: 'textSearch', value: query, ...(options === undefined ? {} : { options }) })
    }
    rangeGt(column: string, range: string): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'rangeGt', value: range }) }
    rangeGte(column: string, range: string): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'rangeGte', value: range }) }
    rangeLt(column: string, range: string): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'rangeLt', value: range }) }
    rangeLte(column: string, range: string): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'rangeLte', value: range }) }
    rangeAdjacent(column: string, range: string): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column, operator: 'rangeAdjacent', value: range }) }
    match(query: Record<string, unknown>): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'simple', column: '', operator: 'match', value: query }) }
    not(column: string, operator: string, value: unknown): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'not', column, operator, value }) }
    or(filters: string, options?: PgReferencedOptions): PgPostgrestBuilder<T> {
        return this.addFilter({ kind: 'or', filters, ...(options?.referencedTable === undefined ? {} : { referencedTable: options.referencedTable }) })
    }
    filter(column: string, operator: string, value: unknown): PgPostgrestBuilder<T> { return this.addFilter({ kind: 'filter', column, operator, value }) }

    order(column: string, options?: PgOrderOptions): PgPostgrestBuilder<T> {
        const parsed = parseEmbedOrderTarget(column)
        const actualColumn = parsed?.column ?? column
        escapeIdentifier(actualColumn)
        const referencedTable = options?.referencedTable ?? parsed?.referencedTable
        if (referencedTable !== undefined) escapeIdentifier(referencedTable)
        const nextOptions: PgOrderOptions = {
            ...(options === undefined ? {} : { ...options }),
            ...(referencedTable === undefined ? {} : { referencedTable }),
        }
        const hasOptions = Object.keys(nextOptions).length > 0
        return this.derive({
            orders: [...this.state.orders, { column: actualColumn, ...(hasOptions ? { options: nextOptions } : {}) }],
        })
    }

    limit(count: number, options?: PgReferencedOptions): PgPostgrestBuilder<T> {
        assertNonNegative(count, 'limit')
        if (options?.referencedTable !== undefined) {
            escapeIdentifier(options.referencedTable)
            return this.derive({ embedLimits: mergeEmbedLimit(this.state.embedLimits, options.referencedTable, { limit: count }) })
        }
        return this.derive({ limit: count })
    }

    range(from: number, to: number, options?: PgReferencedOptions): PgPostgrestBuilder<T> {
        assertNonNegative(from, 'range from')
        assertNonNegative(to, 'range to')
        if (to < from) throw new Error('range 的 to 不能小于 from')
        if (options?.referencedTable !== undefined) {
            escapeIdentifier(options.referencedTable)
            return this.derive({
                embedLimits: mergeEmbedLimit(this.state.embedLimits, options.referencedTable, { limit: to - from + 1, offset: from }),
            })
        }
        return this.derive({ limit: to - from + 1, offset: from })
    }

    abortSignal(signal: AbortSignal): PgPostgrestBuilder<T> {
        return this.derive({ signal })
    }

    single(): PgPostgrestBuilder<T> {
        return this.derive({ singleMode: 'single' })
    }

    maybeSingle(): PgPostgrestBuilder<T> {
        return this.derive({ singleMode: 'maybeSingle' })
    }

    overrideTypes<TNext, _Options extends PgOverrideTypesOptions = PgOverrideTypesOptions>(): PgPostgrestQuery<TNext> {
        return new PgPostgrestBuilder<TNext>(this.executor, this.state, this.relations, this.loader)
    }

    /** 把值行归一为数组：单对象包成数组，空值拒绝 */
    private valueRows(): readonly Record<string, unknown>[] {
        const values = this.state.values
        if (values === undefined) throw new Error('缺少写入值')
        if (isRecord(values)) return [values]
        return values
    }

    /** 绑定值并返回占位符 */
    private bind(context: PgFilterContextImpl, value: unknown): string {
        context.values.push(value)
        return `$${String(context.values.length)}`
    }

    /** 生成写入列清单：按首次出现顺序收集所有行字段 */
    private writeColumns(rows: readonly Record<string, unknown>[]): string[] {
        const seen = new Set<string>()
        const columns: string[] = []
        for (const row of rows) {
            for (const key of Object.keys(row)) {
                if (seen.has(key)) continue
                seen.add(key)
                columns.push(key)
            }
        }
        if (columns.length === 0) throw new Error('写入值缺少字段')
        columns.forEach((column) => escapeIdentifier(column))
        return columns
    }

    /** 生成写操作 SQL：insert/upsert/update/delete 共用，值绑定只在各自分支内进行 */
    private buildWriteSql(context: PgFilterContextImpl, conflictColumns?: readonly string[]): string {
        const table = escapeIdentifier(this.state.table)

        if (this.state.operation === 'insert' || this.state.operation === 'upsert') {
            const rows = this.valueRows()
            const columns = this.writeColumns(rows)
            const quoted = columns.map((column) => escapeIdentifier(column))
            const values = rows.map((row) => `(${columns.map((column) => (
                Object.prototype.hasOwnProperty.call(row, column) ? this.bind(context, row[column]) : 'DEFAULT'
            )).join(', ')})`).join(', ')
            let sql = `INSERT INTO ${table} (${quoted.join(', ')}) VALUES ${values}`
            if (this.state.operation === 'upsert') {
                if (conflictColumns !== undefined && conflictColumns.length > 0) {
                    for (const row of rows) {
                        for (const column of conflictColumns) {
                            if (!Object.prototype.hasOwnProperty.call(row, column)) {
                                throw new Error(`upsert 每行必须包含主键列 ${column}`)
                            }
                        }
                    }
                }
                const target = conflictColumns === undefined
                    ? undefined
                    : conflictColumns.map((column) => escapeIdentifier(column)).join(', ')
                if (this.state.ignoreDuplicates) {
                    sql += target === undefined ? ' ON CONFLICT DO NOTHING' : ` ON CONFLICT (${target}) DO NOTHING`
                } else {
                    if (target === undefined) throw new Error('upsert 缺少冲突列')
                    const assign = quoted.map((column) => `${column} = EXCLUDED.${column}`).join(', ')
                    sql += ` ON CONFLICT (${target}) DO UPDATE SET ${assign}`
                }
            }
            const returning = this.buildReturning()
            if (returning !== undefined) sql += ` RETURNING ${returning}`
            return sql
        }

        if (this.state.operation === 'update') {
            const rows = this.valueRows()
            const columns = this.writeColumns(rows)
            const assignments = columns.map((column) => `${escapeIdentifier(column)} = ${this.bind(context, rows[0]?.[column])}`)
            let sql = `UPDATE ${table} SET ${assignments.join(', ')}`
            const where = this.buildWhere(context, [])
            if (where !== undefined) sql += ` WHERE ${where}`
            const returning = this.buildReturning()
            if (returning !== undefined) sql += ` RETURNING ${returning}`
            return sql
        }

        let sql = `DELETE FROM ${table}`
        const where = this.buildWhere(context, [])
        if (where !== undefined) sql += ` WHERE ${where}`
        const returning = this.buildReturning()
        if (returning !== undefined) sql += ` RETURNING ${returning}`
        return sql
    }

    /** 生成 RETURNING 投影：insert/update/upsert/delete 的链式 select 使用 */
    private buildReturning(): string | undefined {
        if (this.state.columns === undefined) return undefined
        const nodes = parseSelect(this.state.columns)
        const context = createFilterContext()
        const projection = compileSelect(nodes, context, this.relations, '"t0"', this.state.table)
        return projection.columns.map((column) => column.replace(/^"t0"\./u, '')).join(', ')
    }

    /** 生成 WHERE 片段：过滤器 + 关联 !inner 条件 */
    private buildWhere(context: PgFilterContextImpl, innerConditions: readonly string[]): string | undefined {
        const compiled = compileFilters(this.state.filters, context)
        const parts = [...innerConditions]
        if (compiled.hasCondition) parts.push(compiled.text)
        return parts.length === 0 ? undefined : parts.join(' AND ')
    }

    /** 构建嵌入过滤解析器：把 categories.name 之类的路径解析为 EXISTS 子查询 */
    private buildEmbedResolver(nodes: readonly PgSelectNode[], relations: PgPostgrestRelationMap | undefined): ((path: readonly string[]) => PgEmbedMatch | undefined) | undefined {
        const embeds = nodes.filter((node): node is Extract<PgSelectNode, { kind: 'embed' }> => node.kind === 'embed')
        if (embeds.length === 0) return undefined
        const matches: Array<{ names: readonly string[]; match: PgEmbedMatch }> = []
        embeds.forEach((node, index) => {
            const relation = resolveRelation(relations, node.table, node.fkey, this.state.table)
            const alias = escapeIdentifier(`ex${String(index)}`)
            const names = [node.alias ?? node.table, node.table]
            matches.push({
                names: [...new Set(names)],
                match: {
                    from: escapeIdentifier(node.table),
                    alias,
                    join: `${alias}.${escapeIdentifier(relation.foreignKey)} = "t0".${escapeIdentifier(relation.referencedColumn)}`,
                },
            })
        })
        return (path) => {
            const root = path[0]
            if (root === undefined) return undefined
            return matches.find((item) => item.names.includes(root))?.match
        }
    }

    /** 构建嵌入修饰符映射：按嵌入键汇总排序与分页 */
    private buildModifiers(nodes: readonly PgSelectNode[]): ReadonlyMap<string, PgEmbedModifier> | undefined {
        if (this.state.orders.length === 0 && this.state.embedLimits.length === 0) return undefined
        const modifiers = new Map<string, PgEmbedModifier>()
        for (const spec of this.state.orders) {
            const referencedTable = spec.options?.referencedTable
            if (referencedTable === undefined) continue
            const embed = findEmbedNode(nodes, referencedTable)
            if (embed === undefined) throw new Error(`未知的引用表：${referencedTable}`)
            const key = embed.alias ?? embed.table
            const existing = modifiers.get(key) ?? {}
            const order: PgEmbedOrder = {
                column: spec.column,
                ascending: spec.options?.ascending !== false,
                ...(spec.options?.nullsFirst === undefined ? {} : { nullsFirst: spec.options.nullsFirst }),
            }
            modifiers.set(key, { ...existing, orders: [...(existing.orders ?? []), order] })
        }
        for (const item of this.state.embedLimits) {
            const embed = findEmbedNode(nodes, item.table)
            if (embed === undefined) throw new Error(`未知的引用表：${item.table}`)
            const key = embed.alias ?? embed.table
            const existing = modifiers.get(key) ?? {}
            modifiers.set(key, {
                ...existing,
                ...(item.limit === undefined ? {} : { limit: item.limit }),
                ...(item.offset === undefined ? {} : { offset: item.offset }),
            })
        }
        return modifiers.size === 0 ? undefined : modifiers
    }

    /** 生成排序片段：普通列直接排序；引用表仅在 !inner 时追加相关子查询影响父表排序 */
    private buildOrder(nodes: readonly PgSelectNode[], relations: PgPostgrestRelationMap | undefined): string | undefined {
        if (this.state.orders.length === 0) return undefined
        const clauses: string[] = []
        this.state.orders.forEach((spec, index) => {
            const direction = spec.options?.ascending === false ? 'DESC' : 'ASC'
            const nulls = spec.options?.nullsFirst === undefined
                ? ''
                : spec.options.nullsFirst ? ' NULLS FIRST' : ' NULLS LAST'
            const referencedTable = spec.options?.referencedTable
            if (referencedTable === undefined) {
                clauses.push(`${escapeIdentifier(spec.column)} ${direction}${nulls}`)
                return
            }
            const embed = findEmbedNode(nodes, referencedTable)
            if (embed === undefined) throw new Error(`未知的引用表：${referencedTable}`)
            if (!embed.inner) return
            const relation = resolveRelation(relations, embed.table, embed.fkey, this.state.table)
            const alias = escapeIdentifier(`o${String(index)}`)
            const column = `${alias}.${escapeIdentifier(spec.column)}`
            const join = `${alias}.${escapeIdentifier(relation.foreignKey)} = "t0".${escapeIdentifier(relation.referencedColumn)}`
            const subquery = `(SELECT ${column} FROM ${escapeIdentifier(embed.table)} AS ${alias} WHERE ${join} ORDER BY ${column} ${direction}${nulls} LIMIT 1)`
            clauses.push(`${subquery} ${direction}${nulls}`)
        })
        return clauses.length === 0 ? undefined : clauses.join(', ')
    }

    /** 生成读查询 SQL：select 与 rpc 共用投影/过滤/排序骨架 */
    private buildReadSql(context: PgFilterContextImpl, relations: PgPostgrestRelationMap | undefined, countOnly = false, withWindowCount = false): { text: string } {
        const alias = '"t0"'
        const nodes = parseSelect(this.state.columns)
        const modifiers = this.buildModifiers(nodes)
        const projection = compileSelect(nodes, context, relations, alias, this.state.table, { value: 0 }, modifiers)
        const isCountProjection = countOnly || this.state.head || this.state.rpcHead
        // exact count 用窗口函数在同一条查询里附带总数，省去一次独立 count 往返；
        // 内部列名以下划线开头，结果归一时剥离，不暴露给调用方
        const countColumn = withWindowCount && !isCountProjection ? ['count(*) OVER () AS "__pg_total"'] : []
        const columns = isCountProjection ? ['count(*) AS "count"'] : [...projection.columns, ...countColumn]
        const source = this.state.operation === 'rpc'
            ? this.buildRpcSource(context)
            : escapeIdentifier(this.state.table)
        let sql = `SELECT ${columns.join(', ')} FROM ${source} AS ${alias}`
        const where = this.buildWhere(context, projection.innerConditions)
        if (where !== undefined) sql += ` WHERE ${where}`
        if (!countOnly) {
            const order = this.buildOrder(nodes, relations)
            if (order !== undefined) sql += ` ORDER BY ${order}`
            sql += this.buildPaging()
        }
        return { text: sql }
    }

    /** 生成 RPC 函数调用源：命名参数经 $n 绑定 */
    private buildRpcSource(context: PgFilterContextImpl): string {
        const fn = escapeIdentifier(this.state.table)
        const params = this.state.rpcParams ?? {}
        const args = Object.entries(params).map(([key, value]) => `${escapeIdentifier(key)} => ${this.bind(context, value)}`)
        return args.length === 0 ? `${fn}()` : `${fn}(${args.join(', ')})`
    }

    /** 生成分页片段：参数化的 limit/offset */
    private buildPaging(): string {
        let sql = ''
        if (this.state.limit !== undefined) sql += ` LIMIT ${String(this.state.limit)}`
        if (this.state.offset !== undefined) sql += ` OFFSET ${String(this.state.offset)}`
        return sql
    }

    /** 归一查询结果：按 single 模式与 head 分支产出响应 */
    private toResponse(rows: readonly PgRow[], count: number | null | undefined): PgPostgrestResponse<T> {
        if (this.state.head || this.state.rpcHead) {
            const value = rows[0]?.['count']
            const total = typeof value === 'number' ? value : Number(value ?? 0)
            return { data: null, error: null, count: Number.isFinite(total) ? total : 0 }
        }
        if (this.state.singleMode === 'single') {
            if (rows.length !== 1) {
                return { data: null, error: { message: rows.length === 0 ? '查询未返回行' : '查询返回多行', code: 'PGRST116' } }
            }
            const response: PgPostgrestResponse<T> = { data: toData<T>(rows[0] ?? null), error: null }
            return count === undefined ? response : { ...response, count }
        }
        if (this.state.singleMode === 'maybeSingle') {
            if (rows.length > 1) return { data: null, error: { message: '查询返回多行', code: 'PGRST116' } }
            const response: PgPostgrestResponse<T> = { data: toData<T>(rows[0] ?? null), error: null }
            return count === undefined ? response : { ...response, count }
        }
        const response: PgPostgrestResponse<T> = { data: toData<T>(rows), error: null }
        return count === undefined ? response : { ...response, count }
    }

    /** 解析当前查询的外键关系：缺失时经 loader 从系统目录加载 */
    private async resolveRelations(tables: readonly string[]): Promise<PgPostgrestRelationMap | undefined> {
        if (this.loader === undefined || tables.length === 0) return this.relations
        const missing = tables.filter((table) => this.relations?.[table] === undefined)
        if (missing.length === 0) return this.relations
        const loaded = await this.loader.load()
        return mergeRelations(loaded, this.relations)
    }

    /** 解析 upsert 的冲突列：显式 onConflict 优先，否则读取目标表主键 */
    private async resolveUpsertConflict(): Promise<string[] | undefined> {
        if (this.state.onConflict !== undefined) return assertConflictColumns(this.state.onConflict)
        if (this.state.ignoreDuplicates) return undefined
        const result = await this.runQuery(
            `SELECT a.attname AS column_name FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = $1::regclass AND i.indisprimary ORDER BY array_position(i.indkey, a.attnum)`,
            [this.state.table],
        )
        const columns = result.rows
            .map((row) => row['column_name'])
            .filter((value): value is string => typeof value === 'string' && value.length > 0)
        if (columns.length === 0) throw new Error('upsert 需要 onConflict 或目标表存在主键')
        return columns
    }

    /** 执行查询并支持 AbortSignal：触发后立即拒绝调用方等待 */
    private async runQuery(sql: string, params: readonly unknown[]): Promise<PgQueryResult> {
        const signal = this.state.signal
        if (signal?.aborted === true) throw new Error('请求已中止')
        const pending = this.executor.query(sql, params)
        if (signal === undefined) return pending
        return new Promise<PgQueryResult>((resolve, reject) => {
            const handleAbort = (): void => reject(new Error('请求已中止'))
            signal.addEventListener('abort', handleAbort, { once: true })
            pending.then(
                (value) => {
                    signal.removeEventListener('abort', handleAbort)
                    resolve(value)
                },
                (error: unknown) => {
                    signal.removeEventListener('abort', handleAbort)
                    reject(error)
                },
            )
        })
    }

    /** 识别 RPC 标量/JSON 返回：单列且列名等于函数名时解包列值 */
    private unwrapRpcScalar(rows: readonly PgRow[]): { matched: boolean; value: unknown } {
        const functionName = this.state.table.split('.').at(-1) ?? this.state.table
        const first = rows[0]
        if (first === undefined) return { matched: false, value: null }
        const keys = Object.keys(first)
        if (keys.length !== 1 || keys[0] !== functionName) return { matched: false, value: null }
        const values = rows.map((row) => row[functionName])
        return { matched: true, value: values.length === 1 ? values[0] : values }
    }

    /** 执行构建器：生成 SQL、调用执行器并归一响应 */
    private async execute(): Promise<PgPostgrestResponse<T>> {
        try {
            if (this.state.signal?.aborted === true) {
                throw new Error('请求已中止')
            }
            const isWrite = this.state.operation === 'insert' || this.state.operation === 'update'
                || this.state.operation === 'upsert' || this.state.operation === 'delete'
            const isRead = this.state.operation === 'select' || this.state.operation === 'rpc'
            const nodes = parseSelect(this.state.columns)
            const embedTables = isRead ? collectEmbedTables(nodes) : []
            const relations = isRead ? await this.resolveRelations(embedTables) : this.relations
            const context = createFilterContext(isRead ? this.buildEmbedResolver(nodes, relations) : undefined)

            if (isWrite) {
                if ((this.state.operation === 'update' || this.state.operation === 'delete') && this.state.filters.length === 0) {
                    throw new Error(`${this.state.operation} 必须带至少一个过滤器`)
                }
                if (this.state.operation === 'upsert' && this.state.filters.length > 0) {
                    throw new Error('upsert 不支持过滤器，请使用 onConflict 指定冲突列')
                }
                const conflictColumns = this.state.operation === 'upsert' ? await this.resolveUpsertConflict() : undefined
                const sql = this.buildWriteSql(context, conflictColumns)
                const result = await this.runQuery(sql, context.values)
                if (this.state.columns === undefined) {
                    const response: PgPostgrestResponse<T> = { data: null, error: null }
                    return this.state.count === undefined ? response : { ...response, count: result.rowCount }
                }
                return this.toResponse(result.rows, this.state.count === undefined ? undefined : result.rowCount)
            }

            const isHead = this.state.head || this.state.rpcHead
            const isExactCountRequired = this.state.count === 'exact' && !isHead
            const sql = this.buildReadSql(context, relations, false, isExactCountRequired).text
            const result = await this.runQuery(sql, context.values)
            // 从窗口列读取总数并剥离内部列，避免 __pg_total 出现在返回数据中
            const rawTotal = isExactCountRequired ? result.rows[0]?.['__pg_total'] : undefined
            const parsedTotal = rawTotal === undefined ? 0 : Number(rawTotal)
            const total = isExactCountRequired && Number.isFinite(parsedTotal) ? parsedTotal : isExactCountRequired ? 0 : undefined
            const rows = isExactCountRequired
                ? result.rows.map((row): PgRow => {
                    const copy: PgRow = { ...row }
                    delete copy['__pg_total']
                    return copy
                })
                : result.rows

            if (this.state.operation === 'rpc' && this.state.columns === undefined
                && this.state.singleMode === 'none' && !isHead && this.state.count === undefined) {
                const scalar = this.unwrapRpcScalar(rows)
                if (scalar.matched) {
                    return { data: toData<T>(scalar.value), error: null }
                }
            }
            return this.toResponse(rows, total)
        } catch (error) {
            return { data: null, error: toError(error) }
        }
    }

    then<TResult1 = PgPostgrestResponse<T>, TResult2 = never>(
        onfulfilled?: ((value: PgPostgrestResponse<T>) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): PromiseLike<TResult1 | TResult2> {
        return this.execute().then(onfulfilled, onrejected)
    }
}
