/**
 * PostgREST 查询构建器：以不可变状态累积过滤器/修饰符，统一生成参数化 SQL 并归一响应。
 * 复用约定：select/insert/update/upsert/delete/rpc 共用同一执行骨架，过滤器编译复用 filters.ts，
 * 投影编译复用 select.ts；构建器实现 PromiseLike，await 时执行并产出 { data, error }。
 * 关键约束：所有值经 $n 占位符绑定，表名/列名经白名单转义；limit/offset 与冲突列严格校验，
 * 禁止把外部字符串拼进 SQL；single/maybeSingle 在结果层校验行数，head/count 走独立计数分支。
 */

import { escapeIdentifier } from '../sql'
import { isRecord } from '../../../core/guards'
import { compileFilters, createFilterContext } from './filters'
import { compileSelect, parseSelect } from './select'
import type { PgPostgrestExecutor, PgPostgrestError, PgPostgrestQuery, PgPostgrestResponse, PgFilterSpec, PgOrderSpec, PgTextSearchOptions, PgOrderOptions, PgReferencedOptions } from './types'
import type { PgRow } from '../types'
import type { PgFilterContextImpl } from './filters'
import type { PgPostgrestRelationMap } from './select'

/** 操作类型：决定 SQL 生成骨架 */
type PgOperation = 'select' | 'insert' | 'update' | 'upsert' | 'delete' | 'rpc'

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

/** 错误归一：底层异常转为 PostgREST 风格错误负载 */
function toError(error: unknown): PgPostgrestError {
    if (isRecord(error)) {
        const code = typeof error['code'] === 'string' ? error['code'] : undefined
        const message = typeof error['message'] === 'string' ? error['message'] : '未知错误'
        return { message, ...(code === undefined ? {} : { code }) }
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

/** 构造构建器实例：封装查询状态与执行依赖 */
export class PgPostgrestBuilder<T> implements PgPostgrestQuery<T> {
    private readonly executor: PgPostgrestExecutor
    private readonly relations: PgPostgrestRelationMap | undefined
    private readonly state: PgQueryState

    constructor(executor: PgPostgrestExecutor, state: PgQueryState, relations?: PgPostgrestRelationMap) {
        this.executor = executor
        this.state = state
        this.relations = relations
    }

    /** 创建不同操作类型的构建器 */
    static create<T>(executor: PgPostgrestExecutor, operation: PgOperation, table: string, relations?: PgPostgrestRelationMap): PgPostgrestBuilder<T> {
        return new PgPostgrestBuilder<T>(executor, createState(operation, table), relations)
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
        return new PgPostgrestBuilder<TNext>(this.executor, withState(this.state, patch), this.relations)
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
        return this.derive({ orders: [...this.state.orders, { column, ...(options === undefined ? {} : { options }) }] })
    }

    limit(count: number, options?: PgReferencedOptions): PgPostgrestBuilder<T> {
        assertNonNegative(count, 'limit')
        if (options?.referencedTable !== undefined) escapeIdentifier(options.referencedTable)
        return this.derive({ limit: count })
    }

    range(from: number, to: number, options?: PgReferencedOptions): PgPostgrestBuilder<T> {
        assertNonNegative(from, 'range from')
        assertNonNegative(to, 'range to')
        if (to < from) throw new Error('range 的 to 不能小于 from')
        if (options?.referencedTable !== undefined) escapeIdentifier(options.referencedTable)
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

    overrideTypes<TNext>(): PgPostgrestQuery<TNext> {
        return new PgPostgrestBuilder<TNext>(this.executor, this.state, this.relations)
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
    private buildWriteSql(context: PgFilterContextImpl): string {
        const table = escapeIdentifier(this.state.table)

        if (this.state.operation === 'insert' || this.state.operation === 'upsert') {
            const rows = this.valueRows()
            const columns = this.writeColumns(rows)
            const quoted = columns.map((column) => escapeIdentifier(column))
            const values = rows.map((row) => `(${columns.map((column) => this.bind(context, row[column] ?? null)).join(', ')})`).join(', ')
            let sql = `INSERT INTO ${table} (${quoted.join(', ')}) VALUES ${values}`
            if (this.state.operation === 'upsert') {
                if (this.state.ignoreDuplicates) {
                    sql += ' ON CONFLICT DO NOTHING'
                } else {
                    const conflict = this.state.onConflict === undefined ? undefined : assertConflictColumns(this.state.onConflict)
                    const assign = quoted.map((column) => `${column} = EXCLUDED.${column}`).join(', ')
                    sql += conflict === undefined
                        ? ` ON CONFLICT (${quoted.join(', ')}) DO UPDATE SET ${assign}`
                        : ` ON CONFLICT (${conflict.map(escapeIdentifier).join(', ')}) DO UPDATE SET ${assign}`
                }
            }
            const returning = this.buildReturning()
            if (returning !== undefined) sql += ` RETURNING ${returning}`
            return sql
        }

        if (this.state.operation === 'update') {
            const rows = this.valueRows()
            const columns = this.writeColumns(rows)
            const assignments = columns.map((column) => `${escapeIdentifier(column)} = ${this.bind(context, rows[0]?.[column] ?? null)}`)
            let sql = `UPDATE ${table} SET ${assignments.join(', ')}`
            const where = this.buildWhere(context)
            if (where !== undefined) sql += ` WHERE ${where}`
            const returning = this.buildReturning()
            if (returning !== undefined) sql += ` RETURNING ${returning}`
            return sql
        }

        let sql = `DELETE FROM ${table}`
        const where = this.buildWhere(context)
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
    private buildWhere(context: PgFilterContextImpl, innerConditions: readonly string[] = []): string | undefined {
        const compiled = compileFilters(this.state.filters, context)
        const parts = [...innerConditions]
        if (compiled.hasCondition) parts.push(compiled.text)
        return parts.length === 0 ? undefined : parts.join(' AND ')
    }

    /** 生成排序片段：复用 filters 的列名转义 */
    private buildOrder(): string | undefined {
        if (this.state.orders.length === 0) return undefined
        const clauses = this.state.orders.map((spec): string => {
            const target = spec.options?.referencedTable === undefined
                ? spec.column
                : `${spec.options.referencedTable}.${spec.column}`
            const column = escapeIdentifier(target)
            const direction = spec.options?.ascending === false ? 'DESC' : 'ASC'
            const nulls = spec.options?.nullsFirst === undefined
                ? ''
                : spec.options.nullsFirst ? ' NULLS FIRST' : ' NULLS LAST'
            return `${column} ${direction}${nulls}`
        })
        return clauses.join(', ')
    }

    /** 生成读查询 SQL：select 与 rpc 共用投影/过滤/排序骨架 */
    private buildReadSql(context: PgFilterContextImpl, countOnly = false): { text: string; innerConditions: string[] } {
        const alias = '"t0"'
        const projection = countOnly
            ? { columns: ['count(*) AS "count"'], innerConditions: [] as string[] }
            : this.buildReadProjection(context, alias)
        const inner = projection.innerConditions
        const source = this.state.operation === 'rpc'
            ? this.buildRpcSource(context)
            : escapeIdentifier(this.state.table)
        let sql = `SELECT ${projection.columns.join(', ')} FROM ${source} AS ${alias}`
        const where = this.buildWhere(context, inner)
        if (where !== undefined) sql += ` WHERE ${where}`
        if (!countOnly) {
            const order = this.buildOrder()
            if (order !== undefined) sql += ` ORDER BY ${order}`
            sql += this.buildPaging()
        }
        return { text: sql, innerConditions: inner }
    }

    /** 生成 RPC 函数调用源：命名参数经 $n 绑定 */
    private buildRpcSource(context: PgFilterContextImpl): string {
        const fn = escapeIdentifier(this.state.table)
        const params = this.state.rpcParams ?? {}
        const args = Object.entries(params).map(([key, value]) => `${escapeIdentifier(key)} => ${this.bind(context, value)}`)
        return args.length === 0 ? `${fn}()` : `${fn}(${args.join(', ')})`
    }

    /** 生成读投影：head 分支用 count(*)，其余用 select 表达式 */
    private buildReadProjection(context: PgFilterContextImpl, alias: string): { columns: string[]; innerConditions: string[] } {
        if (this.state.head || this.state.rpcHead) return { columns: ['count(*) AS "count"'], innerConditions: [] }
        const nodes = parseSelect(this.state.columns)
        return compileSelect(nodes, context, this.relations, alias, this.state.table)
    }

    /** 独立计数查询：复用过滤条件但不含分页，返回匹配总行数 */
    private async countMatchingRows(): Promise<number> {
        const context = createFilterContext()
        const base = this.buildReadSql(context, true)
        const result = await this.executor.query(base.text, context.values)
        const value = result.rows[0]?.['count']
        const total = typeof value === 'number' ? value : Number(value ?? 0)
        return Number.isFinite(total) ? total : 0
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

    /** 执行构建器：生成 SQL、调用执行器并归一响应 */
    private async execute(): Promise<PgPostgrestResponse<T>> {
        try {
            if (this.state.signal?.aborted === true) {
                throw new Error('请求已中止')
            }
            const context = createFilterContext()
            const isWrite = this.state.operation === 'insert' || this.state.operation === 'update'
                || this.state.operation === 'upsert' || this.state.operation === 'delete'
            const sql = isWrite ? this.buildWriteSql(context) : this.buildReadSql(context).text
            const result = await this.executor.query(sql, context.values)
            if (isWrite && this.state.columns === undefined) {
                const response: PgPostgrestResponse<T> = { data: null, error: null }
                return this.state.count === undefined ? response : { ...response, count: result.rowCount }
            }
            const needsExactCount = this.state.count === 'exact' && !this.state.head && !this.state.rpcHead
            const total = needsExactCount ? await this.countMatchingRows() : undefined
            return this.toResponse(result.rows, total)
        } catch (error) {
            return { data: null, error: toError(error) }
        }
    }

    /** PromiseLike：await 时触发执行 */
    then<TResult1 = PgPostgrestResponse<T>, TResult2 = never>(
        onfulfilled?: ((value: PgPostgrestResponse<T>) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): PromiseLike<TResult1 | TResult2> {
        return this.execute().then(onfulfilled, onrejected)
    }
}
