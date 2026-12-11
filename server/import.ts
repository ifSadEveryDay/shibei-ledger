/** 微信支付、支付宝账单导入：客户端解析文件后分批提交，服务端匹配账户分类并去重。 */
import { and, desc, gte, inArray, isNotNull, lte, sql as dsql } from 'drizzle-orm'
import { transactions } from '../db/schema.ts'
import type { BillImportResponse } from '../shared/contracts.ts'
import { loadActiveCatalog } from './_lib/ai-channels.ts'
import { buildImportRows, counterpartyOf, dropDuplicates } from './_lib/bill-import.ts'
import { db } from './_lib/db.ts'
import { json, parseBody, route } from './_lib/route.ts'
import { billImportSchema } from './_lib/validators.ts'

export default route({
  POST: async (req, res) => {
    const input = parseBody(req, billImportSchema)
    const dates = input.rows.map((row) => row.occurredOn).sort()
    const from = dates[0]!
    const to = dates.at(-1)!
    const counterparties = [...new Set(input.rows.map((row) => row.counterparty).filter(Boolean))]
    const counterpartyExpr = dsql<string>`split_part(${transactions.note}, ' · ', 1)`

    const [catalog, historyRows] = await Promise.all([
      loadActiveCatalog(),
      counterparties.length > 0
        ? db()
            .select({ counterparty: counterpartyExpr, kind: transactions.kind, categoryId: transactions.categoryId })
            .from(transactions)
            .where(and(isNotNull(transactions.categoryId), inArray(counterpartyExpr, counterparties)))
            .orderBy(desc(transactions.createdAt))
            .limit(2000)
        : Promise.resolve([]),
    ])

    const history = new Map<string, { kind: string; categoryId: string }>()
    for (const row of historyRows) {
      const name = counterpartyOf(row.counterparty)
      if (!history.has(name) && row.categoryId) history.set(name, { kind: row.kind, categoryId: row.categoryId })
    }

    const candidates = buildImportRows(input.rows, { source: input.source, ...catalog, history })
    const ids = candidates.map((row) => row.id!)
    const amounts = [...new Set(candidates.map((row) => row.amountCents))]

    const [existingIds, sameAmount] = await Promise.all([
      db().select({ id: transactions.id }).from(transactions).where(inArray(transactions.id, ids)),
      db()
        .select({
          id: transactions.id,
          kind: transactions.kind,
          amountCents: transactions.amountCents,
          occurredOn: transactions.occurredOn,
        })
        .from(transactions)
        .where(and(
          gte(transactions.occurredOn, from),
          lte(transactions.occurredOn, to),
          inArray(transactions.amountCents, amounts),
        )),
    ])

    const imported = new Set(existingIds.map((row) => row.id))
    const fresh = candidates.filter((row) => !imported.has(row.id!))
    const { rows, duplicates } = dropDuplicates(fresh, sameAmount)

    let inserted = 0
    if (rows.length > 0) {
      const written = await db()
        .insert(transactions)
        .values(rows)
        .onConflictDoNothing()
        .returning({ id: transactions.id })
      inserted = written.length
    }

    const payload: BillImportResponse = {
      inserted,
      alreadyImported: candidates.length - fresh.length + (rows.length - inserted),
      duplicates,
    }
    json(res, 200, payload)
  },
})
