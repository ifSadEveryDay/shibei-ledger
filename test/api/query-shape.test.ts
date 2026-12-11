// @vitest-environment node
/** 只生成 SQL 不连接数据库，确认导入与去重依赖的查询形状。 */
import { describe, expect, test } from 'vitest'
import { neon } from '@neondatabase/serverless'
import { drizzle } from 'drizzle-orm/neon-http'
import { and, desc, eq, gte, inArray, isNotNull, lte, ne, or, sql as dsql } from 'drizzle-orm'
import { schema, transactions } from '../../db/schema.ts'

const db = drizzle(neon('postgresql://user:pass@localhost/none'), { schema })

describe('查询形状', () => {
  test('按交易对方取历史分类时用备注第一段比较', () => {
    const expr = dsql<string>`split_part(${transactions.note}, ' · ', 1)`
    const query = db
      .select({ counterparty: expr, kind: transactions.kind })
      .from(transactions)
      .where(and(isNotNull(transactions.categoryId), inArray(expr, ['美团', '滴滴'])))
      .orderBy(desc(transactions.createdAt))
      .limit(2000)
      .toSQL()
    expect(query.sql).toContain(`split_part("transactions"."note", ' · ', 1) in ($1, $2)`)
    expect(query.params).toEqual(['美团', '滴滴', 2000])
  })

  test('导入写入对任意唯一冲突都跳过', () => {
    const query = db
      .insert(transactions)
      .values([{ kind: 'expense', amountCents: 1, occurredOn: '2026-01-01' }])
      .onConflictDoNothing()
      .returning({ id: transactions.id })
      .toSQL()
    expect(query.sql).toMatch(/on conflict do nothing returning "id"$/)
  })

  test('疑似重复检查排除自身并匹配相同或空备注', () => {
    const query = db
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(
        eq(transactions.kind, 'expense'),
        gte(transactions.occurredOn, '2026-01-01'),
        lte(transactions.occurredOn, '2026-01-01'),
        or(eq(transactions.note, '闲鱼'), eq(transactions.note, '')),
        ne(transactions.id, '11111111-1111-4111-8111-111111111111'),
      ))
      .toSQL()
    expect(query.sql).toContain('("transactions"."note" = $4 or "transactions"."note" = $5)')
    expect(query.sql).toContain('"transactions"."id" <> $6')
  })
})
