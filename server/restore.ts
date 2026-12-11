/** 从 JSON 备份恢复：先恢复账户、分类、周期规则与预算，再由客户端分批提交流水。 */
import { eq, inArray } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { accounts, budgets, categories, recurringRules, transactions } from '../db/schema.ts'
import type { RestoreCatalogResponse, RestoreTransactionsResponse } from '../shared/contracts.ts'
import { db, sql } from './_lib/db.ts'
import { planCatalogRestore, planTransactionRestore, type ExistingCatalog } from './_lib/restore.ts'
import { json, parseBody, route } from './_lib/route.ts'
import { restoreSchema, type RestoreCatalogInput, type RestoreTransactionsInput } from './_lib/validators.ts'

async function loadExistingCatalog(): Promise<ExistingCatalog> {
  const [accountRows, categoryRows, ruleRows, budgetRows] = await Promise.all([
    sql()`
      select a.id, a.name, a.archived_at is not null as archived,
        (select count(*) from transactions t where t.account_id = a.id or t.to_account_id = a.id) as txn_count
      from accounts a
    ` as unknown as Promise<Array<{ id: string; name: string; archived: boolean; txn_count: string | number }>>,
    db().select({
      id: categories.id,
      name: categories.name,
      kind: categories.kind,
      parentId: categories.parentId,
      archivedAt: categories.archivedAt,
    }).from(categories),
    db().select({ id: recurringRules.id }).from(recurringRules),
    db().select({ periodMonth: budgets.periodMonth, categoryId: budgets.categoryId }).from(budgets),
  ])

  return {
    accounts: accountRows.map((row) => ({
      id: row.id,
      name: row.name,
      archived: Boolean(row.archived),
      txnCount: Number(row.txn_count),
    })),
    categories: categoryRows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      parentId: row.parentId,
      archived: row.archivedAt !== null,
    })),
    ruleIds: ruleRows.map((row) => row.id),
    budgets: budgetRows,
  }
}

async function restoreCatalog(input: RestoreCatalogInput): Promise<RestoreCatalogResponse> {
  const plan = planCatalogRestore(input, await loadExistingCatalog())

  // 一次批量请求在同一事务内提交，任何一条失败都整体回滚。
  const statements: BatchItem<'pg'>[] = []
  if (plan.accountInserts.length > 0) statements.push(db().insert(accounts).values(plan.accountInserts))
  for (const update of plan.accountUpdates) {
    statements.push(db().update(accounts).set({
      initialBalanceCents: update.initialBalanceCents,
      includeInNetWorth: update.includeInNetWorth,
      updatedAt: new Date(),
    }).where(eq(accounts.id, update.id)))
  }
  const roots = plan.categoryInserts.filter((row) => !row.parentId)
  const children = plan.categoryInserts.filter((row) => row.parentId)
  if (roots.length > 0) statements.push(db().insert(categories).values(roots))
  if (children.length > 0) statements.push(db().insert(categories).values(children))
  if (plan.ruleInserts.length > 0) statements.push(db().insert(recurringRules).values(plan.ruleInserts))
  if (plan.budgetInserts.length > 0) statements.push(db().insert(budgets).values(plan.budgetInserts))

  if (statements.length > 0) {
    await db().batch(statements as [BatchItem<'pg'>, ...BatchItem<'pg'>[]])
  }

  return {
    accountIds: plan.accountIds,
    categoryIds: plan.categoryIds,
    ruleIds: plan.ruleIds,
    created: {
      accounts: plan.accountInserts.length,
      categories: plan.categoryInserts.length,
      rules: plan.ruleInserts.length,
      budgets: plan.budgetInserts.length,
    },
  }
}

async function restoreTransactions(input: RestoreTransactionsInput): Promise<RestoreTransactionsResponse> {
  const categoryIds = [...new Set(input.items.flatMap((item) => (item.categoryId ? [item.categoryId] : [])))]
  const accountIds = [...new Set(input.items.flatMap((item) =>
    [item.accountId, item.toAccountId].filter((id): id is string => id !== null)))]
  const ruleIds = [...new Set(input.items.flatMap((item) => (item.recurringRuleId ? [item.recurringRuleId] : [])))]

  const [categoryRows, accountRows, ruleRows] = await Promise.all([
    categoryIds.length > 0
      ? db().select({ id: categories.id, kind: categories.kind }).from(categories).where(inArray(categories.id, categoryIds))
      : Promise.resolve([]),
    accountIds.length > 0
      ? db().select({ id: accounts.id }).from(accounts).where(inArray(accounts.id, accountIds))
      : Promise.resolve([]),
    ruleIds.length > 0
      ? db().select({ id: recurringRules.id }).from(recurringRules).where(inArray(recurringRules.id, ruleIds))
      : Promise.resolve([]),
  ])

  const { rows, skipped } = planTransactionRestore(input.items, {
    categoryKinds: new Map(categoryRows.map((row) => [row.id, row.kind])),
    accountIds: new Set(accountRows.map((row) => row.id)),
    ruleIds: new Set(ruleRows.map((row) => row.id)),
  })

  if (rows.length === 0) return { inserted: 0, skipped }

  // 已存在的 ID 与同一规则同日的流水都按冲突跳过。
  const inserted = await db()
    .insert(transactions)
    .values(rows)
    .onConflictDoNothing()
    .returning({ id: transactions.id })

  return { inserted: inserted.length, skipped: skipped + rows.length - inserted.length }
}

export default route({
  POST: async (req, res) => {
    const input = parseBody(req, restoreSchema)
    if (input.step === 'catalog') {
      json(res, 200, await restoreCatalog(input))
      return
    }
    json(res, 200, await restoreTransactions(input))
  },
})
