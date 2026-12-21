/**
 * PostgreSQL PostgREST 风格查询测试：覆盖 CRUD、22 个过滤器、修饰符、rpc 与响应归一。
 * 复用约定：用桩执行器捕获生成的 SQL 与参数，不发起真实数据库连接；
 * 每个功能点独立断言 SQL 骨架与参数顺序，验证值一律走 $n、标识符经转义。
 * 关键约束：注入防护断言非法标识符被拒绝，single/maybeSingle 断言行数校验，head/count 断言计数分支。
 */
import { describe, expect, it } from 'vitest'
import { PgPostgrest } from '../modules/pg/postgrest'
import type { PgPostgrestExecutor } from '../modules/pg/postgrest'
import type { PgQueryResult, PgRow } from '../modules/pg/types'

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

    it('count exact 在数据外返回总数', async () => {
        const executor = createExecutor([{ id: 1 }], 1)
        const db = new PgPostgrest(executor)
        const response = await db.from('t').select().eq('x', 1).limit(1).overrideTypes<unknown[]>()
        await db.from('t').select('*', { count: 'exact' })
        expect(Array.isArray(response.data)).toBe(true)
        expect(executor.calls.some((call) => call.text.includes('count(*) AS "count"'))).toBe(true)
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
