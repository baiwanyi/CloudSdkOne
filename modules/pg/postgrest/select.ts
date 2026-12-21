/**
 * PostgREST select 表达式解析与投影生成：支持列、别名、星号、嵌入关联、!inner、外键消歧与 count。
 * 复用约定：解析为 AST 后由 compileSelect 统一生成投影，关联表外键经注入的关系配置提供，
 * 不臆测数据库外键；列名与表名经 escapeIdentifier 转义，禁止外部字符串直接拼进 SQL。
 * 关键约束：顶层逗号按括号深度切分，避免嵌套嵌入被误拆；未知关联因缺少关系配置直接报错；
 * 嵌入内部不接受星号（需显式列名以生成 JSON 键），!inner 通过 EXISTS 约束父表行。
 */

import { escapeIdentifier } from '../sql'
import type { PgFilterContextImpl } from './filters'

/** 关联关系配置：子表外键指向父表的被引用列 */
export interface PgPostgrestRelation {
    readonly table: string
    readonly foreignKey: string
    readonly referencedColumn: string
    readonly parentTable?: string
}

/** 关联关系表：按子表名索引，同名多关系以数组提供 */
export interface PgPostgrestRelationMap {
    readonly [table: string]: PgPostgrestRelation | readonly PgPostgrestRelation[]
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
    let inner = false
    let fkey: string | undefined
    for (const segment of segments.slice(1)) {
        if (segment === 'inner') inner = true
        else fkey = segment
    }
    return { table, inner, ...(fkey === undefined ? {} : { fkey }) }
}

/** 解析单个 select 项 */
function parseSelectItem(raw: string): PgSelectNode {
    const open = raw.indexOf('(')
    if (open < 0) {
        if (raw === '*') return { kind: 'star' }
        const { name, alias } = splitAlias(raw)
        if (name === '*') return { kind: 'star' }
        return { kind: 'column', column: name, ...(alias === undefined ? {} : { alias }) }
    }
    if (!raw.endsWith(')')) throw new Error(`嵌入查询缺少右括号：${raw}`)
    const head = raw.slice(0, open).trim()
    const body = raw.slice(open + 1, -1).trim()
    const { table, inner, fkey } = parseEmbedHead(head)
    const { name, alias } = splitAlias(table)
    const countOnly = body === 'count'
    const children = countOnly ? [] : parseSelect(body)
    return { kind: 'embed', table: name, ...(alias === undefined ? {} : { alias }), inner, ...(fkey === undefined ? {} : { fkey }), countOnly, children }
}

/**
 * 解析 select 表达式为 AST。
 * @param input select 字符串，空值视为星号
 * @returns 语法节点列表
 */
export function parseSelect(input: string | undefined): PgSelectNode[] {
    if (input === undefined || input.trim().length === 0) return [{ kind: 'star' }]
    return splitTopLevel(input).map(parseSelectItem)
}

/** 按表名与可选外键约束从关系配置中选取唯一关系 */
function resolveRelation(
    map: PgPostgrestRelationMap | undefined,
    table: string,
    fkey: string | undefined,
    parentTable: string,
): PgPostgrestRelation {
    const raw = map?.[table]
    const candidates = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw]
    const filtered = fkey === undefined
        ? candidates
        : candidates.filter((item) => item.foreignKey === fkey || item.parentTable === fkey)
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

/** 生成已转义的子查询别名：基于调用方传入的序号 */
function subAlias(index: number): string {
    return escapeIdentifier(`r${String(index)}`)
}

/** 生成 JSON 键字符串字面量：单引号包裹并转义内部单引号 */
function jsonKey(key: string): string {
    return `'${key.replace(/'/gu, "''")}'`
}

/** 生成嵌入关联的 JSON 子查询投影 */
function compileEmbed(
    node: Extract<PgSelectNode, { kind: 'embed' }>,
    context: PgFilterContextImpl,
    map: PgPostgrestRelationMap | undefined,
    parentAlias: string,
    parentTable: string,
    aliasIndex: { value: number },
): { field: PgSelectField; innerCondition?: string } {
    const relation = resolveRelation(map, node.table, node.fkey, parentTable)
    const childAlias = subAlias(aliasIndex.value)
    aliasIndex.value += 1
    const childTable = escapeIdentifier(node.table)
    const foreignKey = escapeIdentifier(relation.foreignKey)
    const referencedColumn = escapeIdentifier(relation.referencedColumn)
    const joinPredicate = `${childAlias}.${foreignKey} = ${parentAlias}.${referencedColumn}`

    if (node.countOnly) {
        const subquery = `(SELECT count(*) FROM ${childTable} AS ${childAlias} WHERE ${joinPredicate})`
        return { field: { key: node.alias ?? node.table, expression: `(SELECT jsonb_build_object('count', ${subquery}))` } }
    }

    const childProjection = compileSelect(node.children, context, map, childAlias, node.table, aliasIndex)
    const objectFields = childProjection.fields.map((field) => `${jsonKey(field.key)}, ${field.expression}`)
    const objectExpression = `jsonb_build_object(${objectFields.join(', ')})`
    const aggregate = `COALESCE(jsonb_agg(${objectExpression}), '[]'::jsonb)`
    const subquery = `(SELECT ${aggregate} FROM ${childTable} AS ${childAlias} WHERE ${joinPredicate})`
    const field: PgSelectField = { key: node.alias ?? node.table, expression: subquery }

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
 * @returns 投影列、字段与 !inner 条件
 */
export function compileSelect(
    nodes: readonly PgSelectNode[],
    context: PgFilterContextImpl,
    map: PgPostgrestRelationMap | undefined,
    parentAlias: string,
    parentTable: string,
    aliasIndex: { value: number } = { value: 0 },
): PgSelectProjection {
    const columns: string[] = []
    const fields: PgSelectField[] = []
    const innerConditions: string[] = []
    for (const node of nodes) {
        if (node.kind === 'star') {
            columns.push(`${parentAlias}.*`)
            if (nodes.length !== 1) throw new Error('星号只能单独使用')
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
        const result = compileEmbed(node, context, map, parentAlias, parentTable, aliasIndex)
        columns.push(`${result.field.expression} AS ${escapeIdentifier(result.field.key)}`)
        fields.push(result.field)
        if (result.innerCondition !== undefined) innerConditions.push(result.innerCondition)
    }
    return { columns, fields, innerConditions }
}
