/**
 * PostgREST 过滤器编译器：把全部过滤器编译为参数化 WHERE 片段。
 * 复用约定：列名经 sql.ts 的 escapeIdentifier 转义，值经 $n 占位符传递，操作符走白名单映射；
 * not/or/filter 递归复用同一套简单操作符编译器，共享参数序列避免编号错位。
 * 关键约束：全文搜索配置以 $n 绑定为 regconfig，禁止拼进 SQL；范围操作符固定为 PostgREST 官方映射，
 * in 列表强制解析为数组且拒绝空集，避免生成恒假或非法 SQL。
 */

import { escapeIdentifier } from '../sql'
import type { PgFilterSpec, PgSimpleFilterOperator } from './types'

/** 编译上下文：累积参数值与占位符编号 */
export interface PgFilterContextImpl {
    values: unknown[]
}

/** 编译结果：WHERE 片段与是否已产生条件 */
export interface PgFilterChunk {
    readonly text: string
    readonly hasCondition: boolean
}

/** 绑定一个值并返回其占位符 */
function bind(context: PgFilterContextImpl, value: unknown): string {
    context.values.push(value)
    return `$${String(context.values.length)}`
}

/** 转义列名：支持 table.column 形态，通配由 escapeIdentifier 处理 */
function column(columnName: string): string {
    return escapeIdentifier(columnName)
}

/** 简单操作符白名单：PostgREST 名称到内部名称的映射 */
const SIMPLE_OPERATORS: Readonly<Record<string, PgSimpleFilterOperator>> = {
    eq: 'eq', neq: 'neq', gt: 'gt', gte: 'gte', lt: 'lt', lte: 'lte',
    like: 'like', ilike: 'ilike', is: 'is', in: 'in',
    contains: 'contains', containedBy: 'containedBy', overlaps: 'overlaps',
    textSearch: 'textSearch', ts: 'textSearch', fts: 'textSearch', plfts: 'textSearch', phfts: 'textSearch', wfts: 'textSearch',
    rangeGt: 'rangeGt', rangeGte: 'rangeGte', rangeLt: 'rangeLt', rangeLte: 'rangeLte', rangeAdjacent: 'rangeAdjacent',
    match: 'match',
}

/** 解析操作符字符串：未知操作符返回 undefined */
export function resolveOperator(raw: string): PgSimpleFilterOperator | undefined {
    return SIMPLE_OPERATORS[raw.toLowerCase()]
}

/** in 值归一：字符串 (a,b,c) 解析为数组，其余保持原样 */
function normalizeInValues(value: unknown): readonly unknown[] {
    if (Array.isArray(value)) return value
    if (typeof value === 'string') {
        const trimmed = value.trim()
        if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
            const inner = trimmed.slice(1, -1)
            if (inner.length === 0) return []
            return inner.split(',').map((item) => item.trim())
        }
    }
    throw new Error('in 过滤器需要数组或 (a,b,c) 形式的字符串')
}

/** 编译 contains/containedBy/overlaps：对象绑定为 jsonb，数组与标量原样绑定 */
function compileMembership(context: PgFilterContextImpl, spec: PgFilterSpec & { kind: 'simple' }, operator: '@>' | '<@' | '&&'): string {
    const value = spec.value
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)) {
        return `${column(spec.column)} ${operator} ${bind(context, JSON.stringify(value))}::jsonb`
    }
    return `${column(spec.column)} ${operator} ${bind(context, value)}`
}

/** 编译简单过滤器：按操作符分派到具体 SQL 表达式 */
function compileSimple(context: PgFilterContextImpl, spec: PgFilterSpec & { kind: 'simple' }): string {
    if (spec.operator === 'match') {
        if (typeof spec.value !== 'object' || spec.value === null || Array.isArray(spec.value)) {
            throw new Error('match 过滤器需要对象')
        }
        const entries = Object.entries(spec.value)
        if (entries.length === 0) throw new Error('match 过滤器需要非空对象')
        const clauses = entries.map(([key, val]) => compileSimple(context, { kind: 'simple', column: key, operator: 'eq', value: val }))
        return `(${clauses.join(' AND ')})`
    }
    const col = column(spec.column)
    switch (spec.operator) {
        case 'eq': return `${col} = ${bind(context, spec.value)}`
        case 'neq': return `${col} <> ${bind(context, spec.value)}`
        case 'gt': return `${col} > ${bind(context, spec.value)}`
        case 'gte': return `${col} >= ${bind(context, spec.value)}`
        case 'lt': return `${col} < ${bind(context, spec.value)}`
        case 'lte': return `${col} <= ${bind(context, spec.value)}`
        case 'like': return `${col} LIKE ${bind(context, spec.value)}`
        case 'ilike': return `${col} ILIKE ${bind(context, spec.value)}`
        case 'is': return spec.value === null ? `${col} IS NULL` : `${col} IS ${bind(context, spec.value)}`
        case 'in': {
            const values = normalizeInValues(spec.value)
            if (values.length === 0) throw new Error('in 过滤器需要非空数组')
            return `${col} IN (${values.map((item) => bind(context, item)).join(', ')})`
        }
        case 'contains': return compileMembership(context, spec, '@>')
        case 'containedBy': return compileMembership(context, spec, '<@')
        case 'overlaps': return compileMembership(context, spec, '&&')
        case 'textSearch': {
            if (typeof spec.value !== 'string') throw new Error('textSearch 查询必须是字符串')
            const config = spec.options?.config ?? 'simple'
            const type = spec.options?.type ?? 'plain'
            const fn = type === 'phrase' ? 'phraseto_tsquery' : type === 'websearch' ? 'websearch_to_tsquery' : 'plainto_tsquery'
            const configPlaceholder = bind(context, config)
            const queryPlaceholder = bind(context, spec.value)
            return `to_tsvector(${configPlaceholder}::regconfig, ${col}) @@ ${fn}(${queryPlaceholder})`
        }
        case 'rangeGt': return `${col} >> ${bind(context, spec.value)}`
        case 'rangeGte': return `${col} &> ${bind(context, spec.value)}`
        case 'rangeLt': return `${col} << ${bind(context, spec.value)}`
        case 'rangeLte': return `${col} &< ${bind(context, spec.value)}`
        case 'rangeAdjacent': return `${col} -|- ${bind(context, spec.value)}`
        default: throw new Error(`不支持的过滤操作符：${spec.operator}`)
    }
}

/** 编译原始操作符字符串（供 not/or/filter 复用）：剥离 not. 前缀并返回取反标记 */
function compileRaw(context: PgFilterContextImpl, columnName: string, operator: string, value: unknown): string {
    const normalized = operator.trim().toLowerCase()
    const isNegated = normalized.startsWith('not.')
    const baseOperator = isNegated ? normalized.slice(4) : normalized
    const resolved = resolveOperator(baseOperator)
    if (resolved === undefined) throw new Error(`不支持的过滤操作符：${operator}`)
    const text = compileSimple(context, { kind: 'simple', column: columnName, operator: resolved, value })
    return isNegated ? `NOT (${text})` : text
}

/** 编译 or：逗号分隔的 列.操作符.值 表达式，用 OR 连接 */
function compileOr(context: PgFilterContextImpl, spec: PgFilterSpec & { kind: 'or' }): string {
    const raw = spec.filters.trim()
    if (raw.length === 0) throw new Error('or 过滤器需要非空表达式')
    const parts = raw.split(',').map((item) => item.trim()).filter((item) => item.length > 0)
    if (parts.length === 0) throw new Error('or 过滤器需要至少一个条件')
    const clauses = parts.map((part): string => {
        const segments = part.split('.')
        if (segments.length < 2) throw new Error(`非法的 or 条件：${part}`)
        const columnName = segments[0] ?? ''
        const operator = segments[1] ?? ''
        const value = segments.slice(2).join('.')
        const resolved = resolveOperator(operator)
        if (resolved === undefined) throw new Error(`不支持的 or 操作符：${operator}`)
        const qualifiedColumn = spec.referencedTable === undefined ? columnName : `${spec.referencedTable}.${columnName}`
        return compileSimple(context, { kind: 'simple', column: qualifiedColumn, operator: resolved, value })
    })
    return `(${clauses.join(' OR ')})`
}

/** 编译单条过滤器描述 */
function compileSpec(context: PgFilterContextImpl, spec: PgFilterSpec): string {
    if (spec.kind === 'or') return compileOr(context, spec)
    if (spec.kind === 'simple') return compileSimple(context, spec)
    if (spec.kind === 'not') {
        const resolved = resolveOperator(spec.operator)
        if (resolved === undefined) throw new Error(`不支持的 not 操作符：${spec.operator}`)
        return `NOT (${compileSimple(context, { kind: 'simple', column: spec.column, operator: resolved, value: spec.value })})`
    }
    return compileRaw(context, spec.column, spec.operator, spec.value)
}

/**
 * 编译一批过滤器为 WHERE 片段。
 * @param specs 过滤器描述列表
 * @param context 参数上下文（跨过滤器共享编号）
 * @returns WHERE 片段（不含 WHERE 关键字）
 */
export function compileFilters(specs: readonly PgFilterSpec[], context: PgFilterContextImpl): PgFilterChunk {
    if (specs.length === 0) return { text: '', hasCondition: false }
    const clauses = specs.map((spec) => compileSpec(context, spec))
    return { text: clauses.join(' AND '), hasCondition: clauses.length > 0 }
}

/** 创建空的参数上下文 */
export function createFilterContext(): PgFilterContextImpl {
    return { values: [] }
}
