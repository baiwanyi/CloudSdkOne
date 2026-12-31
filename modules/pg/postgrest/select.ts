/**
 * PostgREST select 表达式解析与投影生成：支持列、别名、星号、嵌入关联、!inner、外键消歧与 count。
 * 复用约定：解析为 AST 后由 compileSelect 统一生成投影，关联表外键可经注入关系或从 pg_constraint 自动读取；
 * 列名与表名经 escapeIdentifier 转义，禁止外部字符串直接拼进 SQL。
 * 关键约束：顶层逗号按括号深度切分，避免嵌套嵌入被误拆；嵌入内部星号生成 to_jsonb 行对象；
 * 引用表排序与 limit/range 修饰符作用在嵌入子查询内；!inner 通过 EXISTS 约束父表行。
 */

import type { PgFilterContextImpl } from './filters'
import type { PgPostgrestExecutor } from './types'
import { PgSdkError } from '../errors'
import { escapeIdentifier } from '../sql'

/** 嵌入查询最大深度：防止深层相关子查询导致 SQL 体积与执行计划失控 */
const MAX_EMBED_DEPTH = 10

/** 关联关系配置：子表外键指向父表的被引用列 */
export interface PgPostgrestRelation {
    readonly table: string
    readonly foreignKey: string
    readonly referencedColumn: string
    readonly parentTable?: string
    /** 外键约束名（用于 !constraint 消歧） */
    readonly constraint?: string
}

/** 关联关系表：按子表名索引，同名多关系以数组提供 */
export interface PgPostgrestRelationMap {
    readonly [table: string]: PgPostgrestRelation | readonly PgPostgrestRelation[]
}

/** 嵌入关联的排序项 */
export interface PgEmbedOrder {
    readonly column: string
    readonly ascending: boolean
    readonly nullsFirst?: boolean
}

/** 嵌入关联的修饰符（排序与分页） */
export interface PgEmbedModifier {
    readonly orders?: readonly PgEmbedOrder[]
    readonly limit?: number
    readonly offset?: number
}

/** 外键关系懒加载器：从 pg_constraint 自动发现外键关系并缓存 */
export interface PgRelationLoader {
    load(): Promise<PgPostgrestRelationMap>
}

/** select 抽象语法节点 */
export type PgSelectNode =
    | { readonly kind: 'star' }
    | { readonly kind: 'column'; readonly column: string; readonly alias?: string }
    | {
        readonly kind: 'embed'
        readonly table: string
        readonly alias?: string
        readonly inner: boolean
        readonly fkey?: string
        readonly countOnly: boolean
        readonly children: readonly PgSelectNode[]
    }

/** 投影字段：JSON 键与对应 SQL 表达式 */
export interface PgSelectField {
    readonly key: string
    readonly expression: string
}

/** 解析结果：顶层投影列、嵌入字段与父表需追加的 EXISTS 条件 */
export interface PgSelectProjection {
    readonly columns: string[]
    readonly fields: PgSelectField[]
    readonly innerConditions: string[]
}

/** 按顶层逗号切分（括号内不切分） */
function splitTopLevel(input: string): string[] {
    const parts: string[] = []
    let depth = 0
    let start = 0
    for (let index = 0; index < input.length; index += 1) {
        const char = input[index]
        if (char === '(') depth += 1
        else if (char === ')') depth -= 1
        else if (char === ',' && depth === 0) {
            parts.push(input.slice(start, index).trim())
            start = index + 1
        }
    }
    parts.push(input.slice(start).trim())
    return parts.filter((part) => part.length > 0)
}

/** 解析 alias:column 形态：冒号前为别名，冒号后为列/表名 */
function splitAlias(raw: string): { name: string; alias?: string } {
    const index = raw.indexOf(':')
    if (index < 0) return { name: raw }
    const alias = raw.slice(0, index).trim()
    const name = raw.slice(index + 1).trim()
    if (alias.length === 0 || name.length === 0) throw new Error(`非法的别名表达式：${raw}`)
    return { name, alias }
}

/** 解析嵌入头部：table!inner!fkey 形态 */
function parseEmbedHead(raw: string): { table: string; inner: boolean; fkey?: string } {
    const segments = raw.split('!').map((item) => item.trim()).filter((item) => item.length > 0)
    const table = segments[0] ?? ''
    if (table.length === 0) throw new Error('嵌入查询缺少表名')
    let isInner = false
    let fkey: string | undefined
    for (const segment of segments.slice(1)) {
        if (segment === 'inner') isInner = true
        else fkey = segment
    }
    return { table, inner: isInner, ...(fkey === undefined ? {} : { fkey }) }
}

/** 解析单个 select 项 */
function parseSelectItem(raw: string, depth: number): PgSelectNode {
    const open = raw.indexOf('(')
    if (open < 0) {
        if (raw === '*') return { kind: 'star' }
        const { name, alias } = splitAlias(raw)
        if (name === '*') return { kind: 'star' }
        return { kind: 'column', column: name, ...(alias === undefined ? {} : { alias }) }
    }
    if (!raw.endsWith(')')) throw new Error(`嵌入查询缺少右括号：${raw}`)
    if (depth >= MAX_EMBED_DEPTH) throw new Error(`嵌入查询深度超过上限 ${String(MAX_EMBED_DEPTH)}`)
    const head = raw.slice(0, open).trim()
    const body = raw.slice(open + 1, -1).trim()
    const { table, inner: isInner, fkey } = parseEmbedHead(head)
    const { name, alias } = splitAlias(table)
    const isCountOnly = body === 'count'
    const children = isCountOnly ? [] : parseSelect(body, depth + 1)
    return { kind: 'embed', table: name, ...(alias === undefined ? {} : { alias }), inner: isInner, ...(fkey === undefined ? {} : { fkey }), countOnly: isCountOnly, children }
}

/**
 * 解析 select 表达式为 AST。
 * @param input select 字符串，空值视为星号
 * @param depth 当前递归深度，外部调用无需传入
 * @returns 语法节点列表
 */
export function parseSelect(input: string | undefined, depth = 0): PgSelectNode[] {
    if (input === undefined || input.trim().length === 0) return [{ kind: 'star' }]
    return splitTopLevel(input).map((item) => parseSelectItem(item, depth))
}

/** 递归收集 select 中引用的全部嵌入表名 */
export function collectEmbedTables(nodes: readonly PgSelectNode[]): string[] {
    const tables = new Set<string>()
    for (const node of nodes) {
        if (node.kind !== 'embed') continue
        tables.add(node.table)
        for (const child of collectEmbedTables(node.children)) tables.add(child)
    }
    return [...tables]
}

/** 按表名与可选外键约束从关系配置中选取唯一关系 */
export function resolveRelation(
    map: PgPostgrestRelationMap | undefined,
    table: string,
    fkey: string | undefined,
    parentTable: string,
): PgPostgrestRelation {
    const raw = map?.[table]
    const candidates = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw]
    const sameParent = candidates.filter((item) => item.parentTable === undefined || item.parentTable === parentTable)
    const pool = sameParent.length > 0 ? sameParent : candidates
    const filtered = fkey === undefined
        ? pool
        : pool.filter((item) => item.foreignKey === fkey || item.parentTable === fkey
            || item.constraint === fkey || `${parentTable}_${item.foreignKey}_fkey` === fkey)
    if (filtered.length === 0) {
        throw new Error(`缺少关联 ${parentTable} -> ${table} 的外键配置`)
    }
    if (filtered.length > 1) {
        throw new Error(`关联 ${parentTable} -> ${table} 存在多个外键配置，请通过 !外键名 消歧`)
    }
    const relation = filtered[0]
    if (relation === undefined) throw new Error(`关联 ${parentTable} -> ${table} 的外键配置无效`)
    return relation
}

/** 从 pg_constraint 读取外键关系并映射为关系表 */
async function loadForeignKeys(executor: PgPostgrestExecutor): Promise<PgPostgrestRelationMap> {
    try {
        const result = await executor.query(
            `SELECT con.conname AS constraint_name, child.relname AS child_table, parent.relname AS parent_table, att2.attname AS child_column, att1.attname AS parent_column FROM pg_constraint con JOIN pg_class child ON child.oid = con.conrelid JOIN pg_class parent ON parent.oid = con.confrelid JOIN pg_attribute att1 ON att1.attrelid = con.confrelid AND att1.attnum = con.confkey[1] JOIN pg_attribute att2 ON att2.attrelid = con.conrelid AND att2.attnum = con.conkey[1] WHERE con.contype = 'f'`,
            [],
        )
        const map: Record<string, PgPostgrestRelation[]> = {}
        for (const row of result.rows) {
            const childTable = row['child_table']
            const parentTable = row['parent_table']
            const childColumn = row['child_column']
            const parentColumn = row['parent_column']
            const constraint = row['constraint_name']
            if (typeof childTable !== 'string' || typeof parentTable !== 'string'
                || typeof childColumn !== 'string' || typeof parentColumn !== 'string') continue
            const relation: PgPostgrestRelation = {
                table: childTable,
                foreignKey: childColumn,
                referencedColumn: parentColumn,
                parentTable,
                ...(typeof constraint === 'string' ? { constraint } : {}),
            }
            const existing = map[childTable] ?? []
            existing.push(relation)
            map[childTable] = existing
        }
        return map
    } catch (error) {
        const normalized = PgSdkError.from(error)
        // 连接中断、超时与资源耗尽是系统故障，降级为空关系会把真实故障伪装成「缺少外键配置」，必须上抛
        if (normalized.category === 'connection' || normalized.category === 'timeout') throw normalized
        // 权限不足、系统目录不可读等场景降级为空关系，但输出可观测告警，便于排障区分
        console.warn(`[pg] 外键关系加载失败，按空关系处理（${normalized.code}）`)
        return {}
    }
}

/** 创建外键关系懒加载器（首次调用查询系统目录，结果缓存） */
export function createRelationLoader(executor: PgPostgrestExecutor): PgRelationLoader {
    let cache: Promise<PgPostgrestRelationMap> | null = null
    return {
        load(): Promise<PgPostgrestRelationMap> {
            if (cache === null) cache = loadForeignKeys(executor)
            return cache
        },
    }
}

/** 生成已转义的子查询别名：基于调用方传入的序号 */
function subAlias(index: number): string {
    return escapeIdentifier(`r${String(index)}`)
}

/** 生成 JSON 键字符串字面量：单引号包裹并转义内部单引号 */
function jsonKey(key: string): string {
    return `'${key.replace(/'/gu, "''")}'`
}

/** 生成嵌入排序子句：列名带引用别名 */
function buildEmbedOrderClause(alias: string, orders: readonly PgEmbedOrder[] | undefined): string {
    if (orders === undefined || orders.length === 0) return ''
    const clauses = orders.map((order) => {
        const dir = order.ascending ? 'ASC' : 'DESC'
        const nulls = order.nullsFirst === undefined ? '' : order.nullsFirst ? ' NULLS FIRST' : ' NULLS LAST'
        return `${alias}.${escapeIdentifier(order.column)} ${dir}${nulls}`
    })
    return ` ORDER BY ${clauses.join(', ')}`
}

/** 生成嵌入分页子句 */
function buildEmbedPagingClause(modifier: PgEmbedModifier | undefined): string {
    if (modifier === undefined) return ''
    let sql = ''
    if (modifier.limit !== undefined) sql += ` LIMIT ${String(modifier.limit)}`
    if (modifier.offset !== undefined) sql += ` OFFSET ${String(modifier.offset)}`
    return sql
}

/** 生成嵌入关联的 JSON 子查询投影 */
function compileEmbed(
    node: Extract<PgSelectNode, { kind: 'embed' }>,
    context: PgFilterContextImpl,
    map: PgPostgrestRelationMap | undefined,
    parentAlias: string,
    parentTable: string,
    aliasIndex: { value: number },
    modifiers: ReadonlyMap<string, PgEmbedModifier> | undefined,
): { field: PgSelectField; innerCondition?: string } {
    const relation = resolveRelation(map, node.table, node.fkey, parentTable)
    const childAlias = subAlias(aliasIndex.value)
    aliasIndex.value += 1
    const childTable = escapeIdentifier(node.table)
    const foreignKey = escapeIdentifier(relation.foreignKey)
    const referencedColumn = escapeIdentifier(relation.referencedColumn)
    const joinPredicate = `${childAlias}.${foreignKey} = ${parentAlias}.${referencedColumn}`
    const key = node.alias ?? node.table
    const modifier = modifiers?.get(key)

    if (node.countOnly) {
        const subquery = `(SELECT count(*) FROM ${childTable} AS ${childAlias} WHERE ${joinPredicate})`
        return { field: { key, expression: `(SELECT jsonb_build_object('count', ${subquery}))` } }
    }

    const isStar = node.children.length === 1 && node.children[0]?.kind === 'star'
    let objectExpression: string
    if (isStar) {
        objectExpression = `to_jsonb(${childAlias})`
    } else {
        const childProjection = compileSelect(node.children, context, map, childAlias, node.table, aliasIndex, modifiers)
        const objectFields = childProjection.fields.map((field) => `${jsonKey(field.key)}, ${field.expression}`)
        objectExpression = `jsonb_build_object(${objectFields.join(', ')})`
    }

    const aggregateOrder = buildEmbedOrderClause(childAlias, modifier?.orders)
    const paging = buildEmbedPagingClause(modifier)
    let subquery: string
    if (paging.length > 0) {
        const innerAlias = subAlias(aliasIndex.value)
        aliasIndex.value += 1
        const innerJoin = `${innerAlias}.${foreignKey} = ${parentAlias}.${referencedColumn}`
        const innerOrder = buildEmbedOrderClause(innerAlias, modifier?.orders)
        subquery = `(SELECT COALESCE(jsonb_agg(${objectExpression}${aggregateOrder}), '[]'::jsonb) FROM (SELECT * FROM ${childTable} AS ${innerAlias} WHERE ${innerJoin}${innerOrder}${paging}) AS ${childAlias})`
    } else {
        subquery = `(SELECT COALESCE(jsonb_agg(${objectExpression}${aggregateOrder}), '[]'::jsonb) FROM ${childTable} AS ${childAlias} WHERE ${joinPredicate})`
    }
    const field: PgSelectField = { key, expression: subquery }

    if (!node.inner) return { field }
    const innerCondition = `EXISTS (SELECT 1 FROM ${childTable} AS ${childAlias} WHERE ${joinPredicate})`
    return { field, innerCondition }
}

/**
 * 生成 select 投影：顶层转列表达式，嵌入字段保留 JSON 键供上层聚合。
 * @param nodes 解析后的语法节点
 * @param context 参数上下文（嵌入内部过滤预留）
 * @param map 关联关系配置
 * @param parentAlias 父表别名
 * @param parentTable 父表名
 * @param aliasIndex 子查询别名序号
 * @param modifiers 按嵌入键（别名或表名）索引的排序与分页修饰符
 * @returns 投影列、字段与 !inner 条件
 */
export function compileSelect(
    nodes: readonly PgSelectNode[],
    context: PgFilterContextImpl,
    map: PgPostgrestRelationMap | undefined,
    parentAlias: string,
    parentTable: string,
    aliasIndex: { value: number } = { value: 0 },
    modifiers?: ReadonlyMap<string, PgEmbedModifier>,
): PgSelectProjection {
    const columns: string[] = []
    const fields: PgSelectField[] = []
    const innerConditions: string[] = []
    for (const node of nodes) {
        if (node.kind === 'star') {
            if (nodes.length !== 1) throw new Error('星号只能单独使用')
            columns.push(`${parentAlias}.*`)
            fields.push({ key: '*', expression: `${parentAlias}.*` })
            continue
        }
        if (node.kind === 'column') {
            const expression = `${parentAlias}.${escapeIdentifier(node.column)}`
            const key = node.alias ?? node.column
            columns.push(node.alias === undefined ? expression : `${expression} AS ${escapeIdentifier(node.alias)}`)
            fields.push({ key, expression })
            continue
        }
        const result = compileEmbed(node, context, map, parentAlias, parentTable, aliasIndex, modifiers)
        columns.push(`${result.field.expression} AS ${escapeIdentifier(result.field.key)}`)
        fields.push(result.field)
        if (result.innerCondition !== undefined) innerConditions.push(result.innerCondition)
    }
    return { columns, fields, innerConditions }
}
