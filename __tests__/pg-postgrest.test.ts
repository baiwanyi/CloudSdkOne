/**
 * PostgreSQL PostgREST 风格查询测试：覆盖 CRUD、22 个过滤器、修饰符、rpc 与响应归一。
 * 复用约定：用桩执行器捕获生成的 SQL 与参数，不发起真实数据库连接；
 * 每个功能点独立断言 SQL 骨架与参数顺序，验证值一律走 $n、标识符经转义。
 * 关键约束：注入防护断言非法标识符被拒绝，single/maybeSingle 断言行数校验，head/count 断言计数分支。
 */
import { describe, expect, it } from 'vitest'
import type { PgPostgrestExecutor } from '../modules/pg/postgrest'
import type { PgQueryResult, PgRow } from '../modules/pg/types'
import { PgPostgrest } from '../modules/pg/postgrest'

interface RecordedQuery {
    text: string
    params: readonly unknown[]
}

function createExecutor(rows: readonly PgRow[] = [], rowCount = rows.length): PgPostgrestExecutor & { calls: RecordedQuery[] } {
    const calls: RecordedQuery[] = []
    const stub = {
        calls,
        query: async (text: string, params?: readonly unknown[]): Promise<PgQueryResult> => {
            calls.push({ text, params: params ?? [] })
            return { rows: [...rows], rowCount, command: 'SELECT', fields: [], durationMs: 1 }
        },
    }
    return stub as PgPostgrestExecutor & { calls: RecordedQuery[] }
}

describe('CRUD SQL 骨架', () => {
    it('select 生成参数化投影与过滤', async () => {
        const executor = createExecutor([{ id: 1, title: 'a' }])
        const db = new PgPostgrest(executor)
        const response = await db.from('articles').select<{ id: number }[]>('id, title').eq('id', 1)
        expect(response.error).toBeNull()
        expect(response.data).toEqual([{ id: 1, title: 'a' }])
        expect(executor.calls[0]?.text).toContain('SELECT "t0"."id", "t0"."title" FROM "articles" AS "t0"')
        expect(executor.calls[0]?.text).toContain('WHERE "id" = $1')
        expect(executor.calls[0]?.params).toEqual([1])
    })

    it('列别名按 别名:列 解析', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        await db.from('articles').select('t:title')
        expect(executor.calls[0]?.text).toContain('"t0"."title" AS "t"')
    })

    it('嵌入别名按 别名:表 解析', async () => {
        const executor = createExecutor([{ id: 1 }])
        const db = new PgPostgrest(executor, {
            categories: { table: 'categories', foreignKey: 'article_id', referencedColumn: 'id' },
        })
        await db.from('articles').select('cats:categories(name)')
        expect(executor.calls[0]?.text).toContain(') AS "cats"')
    })

    it('insert 生成 VALUES 并参数化写入值', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        await db.from('articles').insert({ title: '新文章', views: 0 })
        expect(executor.calls[0]?.text).toContain('INSERT INTO "articles" ("title", "views") VALUES ($1, $2)')
        expect(executor.calls[0]?.params).toEqual(['新文章', 0])
    })

    it('insert 批量生成多行 VALUES', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        await db.from('articles').insert([{ title: 'a' }, { title: 'b' }])
        expect(executor.calls[0]?.text).toContain('VALUES ($1), ($2)')
        expect(executor.calls[0]?.params).toEqual(['a', 'b'])
    })

    it('update 必须生成 SET 与 WHERE', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        await db.from('articles').update({ title: '改' }).eq('id', 1)
        expect(executor.calls[0]?.text).toContain('UPDATE "articles" SET "title" = $1 WHERE "id" = $2')
        expect(executor.calls[0]?.params).toEqual(['改', 1])
    })

    it('upsert 使用 ON CONFLICT DO UPDATE', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        await db.from('articles').upsert({ id: 1, title: 't' }, { onConflict: 'id' })
        expect(executor.calls[0]?.text).toContain('ON CONFLICT ("id") DO UPDATE SET')
    })

    it('upsert ignoreDuplicates 使用 DO NOTHING', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        await db.from('articles').upsert({ id: 1 }, { ignoreDuplicates: true })
        expect(executor.calls[0]?.text).toContain('ON CONFLICT DO NOTHING')
    })

    it('delete 生成 DELETE 与 WHERE', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        await db.from('articles').delete().eq('status', 'draft')
        expect(executor.calls[0]?.text).toContain('DELETE FROM "articles" WHERE "status" = $1')
    })

    it('写操作链式 select 生成 RETURNING', async () => {
        const executor = createExecutor([{ id: 1 }])
        const db = new PgPostgrest(executor)
        await db.from('articles').insert({ title: 'x' }).select('id')
        expect(executor.calls[0]?.text).toContain('RETURNING "id"')
    })
})

describe('过滤器编译', () => {
    const cases: ReadonlyArray<[string, (db: PgPostgrest) => PromiseLike<unknown>, string]> = [
        ['eq', (db) => db.from('t').select().eq('a', 1), '"a" = $1'],
        ['neq', (db) => db.from('t').select().neq('a', 1), '"a" <> $1'],
        ['gt', (db) => db.from('t').select().gt('a', 1), '"a" > $1'],
        ['gte', (db) => db.from('t').select().gte('a', 1), '"a" >= $1'],
        ['lt', (db) => db.from('t').select().lt('a', 1), '"a" < $1'],
        ['lte', (db) => db.from('t').select().lte('a', 1), '"a" <= $1'],
        ['like', (db) => db.from('t').select().like('a', '%x%'), '"a" LIKE $1'],
        ['ilike', (db) => db.from('t').select().ilike('a', '%x%'), '"a" ILIKE $1'],
        ['is null', (db) => db.from('t').select().is('a', null), '"a" IS NULL'],
        ['in', (db) => db.from('t').select().in('a', [1, 2, 3]), '"a" IN ($1, $2, $3)'],
        ['contains jsonb', (db) => db.from('t').select().contains('meta', { k: 'v' }), '"a"'],
        ['containedBy', (db) => db.from('t').select().containedBy('tags', ['x']), '"tags" <@ $1'],
        ['overlaps', (db) => db.from('t').select().overlaps('tags', ['x']), '"tags" && $1'],
        ['textSearch', (db) => db.from('t').select().textSearch('body', '云开发'), 'to_tsvector($1::regconfig, "body")'],
        ['rangeGt', (db) => db.from('t').select().rangeGt('period', '[1,2)'), '"period" >> $1'],
        ['rangeGte', (db) => db.from('t').select().rangeGte('period', '[1,2)'), '"period" &> $1'],
        ['rangeLt', (db) => db.from('t').select().rangeLt('period', '[1,2)'), '"period" << $1'],
        ['rangeLte', (db) => db.from('t').select().rangeLte('period', '[1,2)'), '"period" &< $1'],
        ['rangeAdjacent', (db) => db.from('t').select().rangeAdjacent('period', '[1,2)'), '"period" -|- $1'],
        ['match', (db) => db.from('t').select().match({ a: 1, b: 2 }), '("a" = $1 AND "b" = $2)'],
        ['not', (db) => db.from('t').select().not('a', 'eq', 1), 'NOT ("a" = $1)'],
        ['or', (db) => db.from('t').select().or('a.eq.1,b.eq.2'), 'OR'],
        ['filter', (db) => db.from('t').select().filter('a', 'in', '(1,2)'), '"a" IN ($1, $2)'],
    ]
    for (const [name, run, fragment] of cases) {
        it(`编译 ${name} 过滤器`, async () => {
            const executor = createExecutor()
            await run(new PgPostgrest(executor))
            const text = executor.calls[0]?.text ?? ''
            if (name === 'contains jsonb') {
                expect(text).toContain('"meta" @> $1::jsonb')
            } else {
                expect(text).toContain(fragment)
            }
        })
    }
})

describe('修饰符', () => {
    it('order/limit/range 生成排序与分页', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        await db.from('t').select().order('created', { ascending: false }).order('id').range(5, 9)
        const text = executor.calls[0]?.text ?? ''
        expect(text).toContain('ORDER BY "created" DESC, "id" ASC')
        expect(text).toContain('LIMIT 5 OFFSET 5')
    })

    it('order nullsFirst 生成 NULLS 子句', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        await db.from('t').select().order('a', { nullsFirst: true })
        expect(executor.calls[0]?.text).toContain('NULLS FIRST')
    })

    it('head 仅返回 count', async () => {
        const executor = createExecutor([{ count: 7 }])
        const db = new PgPostgrest(executor)
        const response = await db.from('articles').select('*', { count: 'exact', head: true })
        expect(response.count).toBe(7)
        expect(response.data).toBeNull()
        expect(executor.calls[0]?.text).toContain('count(*) AS "count"')
    })

    it('count exact 用窗口函数在同一次查询返回总数', async () => {
        const executor = createExecutor([{ id: 1, __pg_total: 7 }], 1)
        const db = new PgPostgrest(executor)
        const response = await db.from('t').select('*', { count: 'exact' }).eq('x', 1).limit(1).overrideTypes<unknown[]>()
        expect(Array.isArray(response.data)).toBe(true)
        expect(response.data).toEqual([{ id: 1 }])
        expect(response.count).toBe(7)
        expect(executor.calls).toHaveLength(1)
        expect(executor.calls[0]?.text).toContain('count(*) OVER () AS "__pg_total"')
    })

    it('single 返回单行对象', async () => {
        const executor = createExecutor([{ id: 1 }])
        const db = new PgPostgrest(executor)
        const response = await db.from('t').select().single()
        expect(response.data).toEqual({ id: 1 })
    })

    it('single 多行时报错', async () => {
        const executor = createExecutor([{ id: 1 }, { id: 2 }])
        const db = new PgPostgrest(executor)
        const response = await db.from('t').select().single()
        expect(response.error?.code).toBe('PGRST116')
    })

    it('maybeSingle 零行时返回 null', async () => {
        const executor = createExecutor([])
        const db = new PgPostgrest(executor)
        const response = await db.from('t').select().maybeSingle()
        expect(response.data).toBeNull()
        expect(response.error).toBeNull()
    })

    it('abortSignal 已中止时返回错误', async () => {
        const executor = createExecutor([{ id: 1 }])
        const db = new PgPostgrest(executor)
        const controller = new AbortController()
        controller.abort()
        const response = await db.from('t').select().abortSignal(controller.signal)
        expect(response.error).not.toBeNull()
        expect(executor.calls).toHaveLength(0)
    })
})

describe('RPC 调用', () => {
    it('rpc 生成命名参数函数调用', async () => {
        const executor = createExecutor([{ value: 3 }])
        const db = new PgPostgrest(executor)
        const response = await db.rpc<{ value: number }[]>('add_numbers', { a: 1, b: 2 })
        expect(response.data).toEqual([{ value: 3 }])
        expect(executor.calls[0]?.text).toContain('"add_numbers"("a" => $1, "b" => $2)')
        expect(executor.calls[0]?.params).toEqual([1, 2])
    })

    it('rpc 支持链式过滤与排序', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        await db.rpc('search', { keyword: 'x' }).eq('status', 'published').order('id').limit(5)
        const text = executor.calls[0]?.text ?? ''
        expect(text).toContain('WHERE "status" = $2')
        expect(text).toContain('ORDER BY "id" ASC')
        expect(text).toContain('LIMIT 5')
    })
})

describe('关联查询', () => {
    it('嵌入关联生成 JSON 子查询', async () => {
        const executor = createExecutor([{ id: 1 }])
        const db = new PgPostgrest(executor, {
            categories: { table: 'categories', foreignKey: 'article_id', referencedColumn: 'id' },
        })
        await db.from('articles').select('id, categories(name)')
        const text = executor.calls[0]?.text ?? ''
        expect(text).toContain('jsonb_agg')
        expect(text).toContain('FROM "categories" AS "r0"')
        expect(text).toContain('"r0"."article_id" = "t0"."id"')
        expect(text).toContain(') AS "categories"')
    })

    it('缺少关系配置时报错', async () => {
        const executor = createExecutor([{ id: 1 }])
        const db = new PgPostgrest(executor)
        const response = await db.from('articles').select('id, categories(name)')
        expect(response.error).not.toBeNull()
    })
})

describe('注入防护', () => {
    it('非法列名被拒绝', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        const response = await db.from('t').select().eq('a" OR 1=1', 1)
        expect(response.error).not.toBeNull()
        expect(executor.calls).toHaveLength(0)
    })

    it('非法冲突列被拒绝', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        const response = await db.from('t').upsert({ id: 1 }, { onConflict: 'id); DROP TABLE t;--' })
        expect(response.error).not.toBeNull()
        expect(executor.calls).toHaveLength(0)
    })
})

describe('PostgREST 契约对齐修复', () => {
    const relation = {
        categories: { table: 'categories', foreignKey: 'article_id', referencedColumn: 'id', parentTable: 'articles' },
    }

    function createCustomExecutor(
        handler: (text: string, params: readonly unknown[]) => Promise<PgQueryResult>,
        calls?: RecordedQuery[],
    ): PgPostgrestExecutor {
        const stub = {
            query: async (text: string, params?: readonly unknown[]): Promise<PgQueryResult> => {
                calls?.push({ text, params: params ?? [] })
                return handler(text, params ?? [])
            },
        }
        return stub as PgPostgrestExecutor
    }

    it('is 布尔值生成 IS TRUE / IS FALSE 字面量', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        await db.from('t').select().is('active', true)
        await db.from('t').select().is('deleted', false)
        expect(executor.calls[0]?.text).toContain('"active" IS TRUE')
        expect(executor.calls[0]?.params).toEqual([])
        expect(executor.calls[1]?.text).toContain('"deleted" IS FALSE')
    })

    it('or 支持括号列表、not.like 与 is.null', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        await db.from('t').select().or('id.in.(5,6,7), name.not.like.%test%')
        await db.from('t').select().or("(deleted_at.is.null,status.eq.active)")
        const first = executor.calls[0]
        expect(first?.text).toContain('("id" IN ($1, $2, $3) OR NOT ("name" LIKE $4))')
        expect(first?.params).toEqual(['5', '6', '7', '%test%'])
        expect(executor.calls[1]?.text).toContain('("deleted_at" IS NULL OR "status" = $1)')
    })

    it('or 与 filter 支持关联列经 EXISTS 过滤', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor, relation)
        await db.from('articles').select('id, categories(name)').filter('categories.name', 'eq', '技术')
        await db.from('articles').select('id, categories(name)').or('name.like.%x%', { referencedTable: 'categories' })
        expect(executor.calls[0]?.text).toContain('EXISTS (SELECT 1 FROM "categories" AS "ex0" WHERE "ex0"."article_id" = "t0"."id" AND "name" = $1)')
        expect(executor.calls[0]?.params).toEqual(['技术'])
        expect(executor.calls[1]?.text).toContain('EXISTS (SELECT 1 FROM "categories" AS "ex0"')
        expect(executor.calls[1]?.params).toEqual(['%x%'])
    })

    it('嵌入星号生成 to_jsonb 行对象聚合', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor, relation)
        await db.from('articles').select('id, categories(*)')
        const text = executor.calls[0]?.text ?? ''
        expect(text).toContain('jsonb_agg(to_jsonb("r0")')
        expect(text).not.toContain('jsonb_build_object(\'*\', "r0".*)')
    })

    it('未注入关系时自动从 pg_constraint 加载外键', async () => {
        const calls: RecordedQuery[] = []
        const executor = createCustomExecutor(async (text) => {
            if (text.includes('pg_constraint')) {
                return {
                    rows: [{
                        constraint_name: 'articles_categories_fkey',
                        child_table: 'categories',
                        parent_table: 'articles',
                        child_column: 'article_id',
                        parent_column: 'id',
                    }],
                    rowCount: 1,
                    command: 'SELECT',
                    fields: [],
                    durationMs: 1,
                }
            }
            return { rows: [{ id: 1 }], rowCount: 1, command: 'SELECT', fields: [], durationMs: 1 }
        }, calls)
        const response = await new PgPostgrest(executor).from('articles').select('id, categories(name)')
        expect(response.error).toBeNull()
        expect(calls[0]?.text).toContain('pg_constraint')
        expect(calls[1]?.text).toContain('FROM "categories" AS "r0"')
    })

    it('引用表排序与分页作用在嵌入内部，!inner 同时影响父表排序', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor, relation)
        await db.from('articles')
            .select('id, categories!inner(name)')
            .order('name', { referencedTable: 'categories', ascending: false })
            .limit(2, { referencedTable: 'categories' })
        const text = executor.calls[0]?.text ?? ''
        expect(text).toContain('"r0"."name" DESC')
        expect(text).toContain('LIMIT 2')
        expect(text).toContain('SELECT "o0"."name" FROM "categories" AS "o0"')
        expect(text).toContain('ORDER BY (SELECT "o0"."name"')
    })

    it('order("alias(column)") 解析为嵌入列排序', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor, relation)
        await db.from('articles').select('id, category:categories(name)').order('category(name)', { ascending: true })
        const text = executor.calls[0]?.text ?? ''
        expect(text).toContain('jsonb_agg(jsonb_build_object(\'name\', "r0"."name") ORDER BY "r0"."name" ASC)')
    })

    it('rpc 标量、JSON 返回直接解包，表返回保持数组', async () => {
        const scalarRows = createExecutor([{ add_numbers: 3 }])
        expect((await new PgPostgrest(scalarRows).rpc('add_numbers', { a: 1, b: 2 })).data).toBe(3)

        const jsonRows = createExecutor([{ get_article_stats: { total: 15, latest: '2026-04-01T00:00:00Z' } }])
        expect((await new PgPostgrest(jsonRows).rpc('get_article_stats')).data)
            .toEqual({ total: 15, latest: '2026-04-01T00:00:00Z' })

        const tableRows = createExecutor([{ id: 1, title: '云开发' }])
        expect((await new PgPostgrest(tableRows).rpc('search_articles', { keyword: '云开发' })).data)
            .toEqual([{ id: 1, title: '云开发' }])
    })

    it('upsert 未传 onConflict 时按表主键冲突更新', async () => {
        const calls: RecordedQuery[] = []
        const executor = createCustomExecutor(async (text) => {
            if (text.includes('pg_index')) {
                return {
                    rows: [{ column_name: 'id' }],
                    rowCount: 1,
                    command: 'SELECT',
                    fields: [],
                    durationMs: 1,
                }
            }
            return { rows: [], rowCount: 1, command: 'INSERT', fields: [], durationMs: 1 }
        }, calls)
        const response = await new PgPostgrest(executor).from('articles').upsert({ id: 1, title: 't' })
        expect(response.error).toBeNull()
        expect(calls[0]?.text).toContain('pg_index')
        expect(calls[0]?.params).toEqual(['articles'])
        expect(calls[1]?.text).toContain('ON CONFLICT ("id") DO UPDATE SET')
    })

    it('upsert 无法确定冲突列时返回错误', async () => {
        const executor = createExecutor([])
        const response = await new PgPostgrest(executor).from('articles').upsert({ title: 't' })
        expect(response.error?.message).toContain('onConflict')
    })

    it('upsert 带过滤器时返回错误且不执行 SQL', async () => {
        const executor = createExecutor()
        const response = await new PgPostgrest(executor)
            .from('articles').upsert({ id: 1, title: 't' }, { onConflict: 'id' }).eq('status', 'x')
        expect(response.error?.message).toContain('不支持过滤器')
        expect(executor.calls).toHaveLength(0)
    })

    it('upsert 缺失主键列时返回错误且不执行 SQL', async () => {
        const executor = createExecutor()
        const response = await new PgPostgrest(executor)
            .from('articles').upsert({ title: 't' }, { onConflict: 'id' })
        expect(response.error?.message).toContain('主键列')
        expect(executor.calls).toHaveLength(0)
    })

    it('ignoreDuplicates 与 onConflict 同时指定时保留冲突列', async () => {
        const executor = createExecutor()
        await new PgPostgrest(executor).from('articles').upsert({ id: 1 }, { ignoreDuplicates: true, onConflict: 'id' })
        expect(executor.calls[0]?.text).toContain('ON CONFLICT ("id") DO NOTHING')
    })

    it('insert 多行缺失列使用 DEFAULT 而非 NULL', async () => {
        const executor = createExecutor()
        await new PgPostgrest(executor).from('articles').insert([{ title: 'a' }, { title: 'b', views: 1 }])
        expect(executor.calls[0]?.text).toContain('VALUES ($1, DEFAULT), ($2, $3)')
        expect(executor.calls[0]?.params).toEqual(['a', 'b', 1])
    })

    it('update/delete 无过滤器时返回错误且不执行 SQL', async () => {
        const executor = createExecutor()
        const db = new PgPostgrest(executor)
        const updateResponse = await db.from('articles').update({ title: 'x' })
        const deleteResponse = await db.from('articles').delete()
        expect(updateResponse.error?.message).toContain('过滤器')
        expect(deleteResponse.error?.message).toContain('过滤器')
        expect(executor.calls).toHaveLength(0)
    })

    it('底层错误保留 details/hint', async () => {
        const executor = createCustomExecutor(async () => {
            throw { code: '23505', message: 'duplicate key', details: 'Key (id)=(1)', hint: 'use upsert' }
        })
        const response = await new PgPostgrest(executor).from('t').select()
        expect(response.error).toEqual({
            code: '23505',
            message: 'duplicate key',
            details: 'Key (id)=(1)',
            hint: 'use upsert',
        })
    })

    it('count exact 带 !inner 时查询包含 EXISTS 条件', async () => {
        const executor = createExecutor([{ id: 1, __pg_total: 2 }])
        const db = new PgPostgrest(executor, relation)
        const response = await db.from('articles').select('id, categories!inner(name)', { count: 'exact' }).overrideTypes<unknown[]>()
        expect(response.count).toBe(2)
        expect(executor.calls).toHaveLength(1)
        expect(executor.calls[0]?.text).toContain('EXISTS (SELECT 1 FROM "categories"')
        expect(executor.calls[0]?.text).toContain('count(*) OVER () AS "__pg_total"')
    })

    it('abortSignal 中止运行中的查询', async () => {
        let release: (() => void) | undefined
        const executor = createCustomExecutor(async () => new Promise((resolve) => {
            release = () => resolve({ rows: [], rowCount: 0, command: 'SELECT', fields: [], durationMs: 1 })
        }))
        const controller = new AbortController()
        const pending = new PgPostgrest(executor).from('t').select().abortSignal(controller.signal)
        controller.abort()
        const response = await pending
        expect(response.error?.message).toContain('中止')
        release?.()
    })

    it('覆盖写操作带 select 与 count 时回传 rowCount', async () => {
        const executor = createExecutor([{ id: 1 }], 1)
        const response = await new PgPostgrest(executor).from('t').insert({ title: 'x' }, { count: 'exact' }).select('id')
        expect(response.count).toBe(1)
        expect(response.data).toEqual([{ id: 1 }])
    })
})
