/**
 * 备份恢复为合并写入，不删除也不覆盖现有数据。
 *
 * 账户与分类先按 ID 对应，再按名称对应到现有记录（新部署的预置项 ID 与备份不同），
 * 都找不到时用备份里的 ID 新建。流水按 ID 去重，引用缺失或形态不合法的记录跳过。
 */
import type { NewAccount, NewBudget, NewCategory, NewRecurringRule, NewTransaction } from '../../db/schema.ts'
import type { CategoryKind, TransactionKind } from '../../shared/domain.ts'
import type { RestoreCatalogInput, RestoreTransactionsInput } from './validators.ts'

export interface ExistingCatalog {
  accounts: Array<{ id: string; name: string; archived: boolean; txnCount: number }>
  categories: Array<{ id: string; name: string; kind: CategoryKind; parentId: string | null; archived: boolean }>
  ruleIds: string[]
  /** 已有预算的 (月份 1 号, 分类) 组合，分类为 null 表示总预算 */
  budgets: Array<{ periodMonth: string; categoryId: string | null }>
}

export interface CatalogPlan {
  accountIds: Record<string, string>
  categoryIds: Record<string, string>
  ruleIds: Record<string, string>
  accountInserts: NewAccount[]
  /** 名称对应到尚无流水的现有账户时，带入备份的初始余额与净资产设置 */
  accountUpdates: Array<{ id: string; initialBalanceCents: number; includeInNetWorth: boolean }>
  /** 一级在前、二级在后，保证父分类先写入 */
  categoryInserts: NewCategory[]
  ruleInserts: NewRecurringRule[]
  budgetInserts: NewBudget[]
}

const nameKey = (value: string) => value.trim().normalize('NFKC')

function archivedDate(value: string | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? new Date() : date
}

/** 与数据库 CHECK 约束一致的收支与转账形态 */
export function validShape(row: {
  kind: TransactionKind
  categoryId: string | null
  accountId: string | null
  toAccountId: string | null
}): boolean {
  if (row.kind === 'transfer') {
    return row.categoryId === null && row.accountId !== null && row.toAccountId !== null
      && row.accountId !== row.toAccountId
  }
  return row.toAccountId === null
}

export function planCatalogRestore(backup: RestoreCatalogInput, existing: ExistingCatalog): CatalogPlan {
  const plan: CatalogPlan = {
    accountIds: {},
    categoryIds: {},
    ruleIds: {},
    accountInserts: [],
    accountUpdates: [],
    categoryInserts: [],
    ruleInserts: [],
    budgetInserts: [],
  }

  // 账户
  const accountById = new Map(existing.accounts.map((row) => [row.id, row]))
  const accountByName = new Map<string, (typeof existing.accounts)[number]>()
  for (const row of existing.accounts) {
    if (!row.archived && !accountByName.has(nameKey(row.name))) accountByName.set(nameKey(row.name), row)
  }
  const usedAccounts = new Set<string>()

  for (const account of backup.accounts) {
    if (accountById.has(account.id)) {
      plan.accountIds[account.id] = account.id
      usedAccounts.add(account.id)
      continue
    }
    const archived = archivedDate(account.archived_at)
    const match = archived === null ? accountByName.get(nameKey(account.name)) : undefined
    if (match && !usedAccounts.has(match.id)) {
      plan.accountIds[account.id] = match.id
      usedAccounts.add(match.id)
      if (match.txnCount === 0) {
        plan.accountUpdates.push({
          id: match.id,
          initialBalanceCents: account.initial_balance_cents,
          includeInNetWorth: account.include_in_net_worth,
        })
      }
      continue
    }
    plan.accountIds[account.id] = account.id
    usedAccounts.add(account.id)
    plan.accountInserts.push({
      id: account.id,
      name: account.name,
      kind: account.kind,
      icon: account.icon,
      initialBalanceCents: account.initial_balance_cents,
      includeInNetWorth: account.include_in_net_worth,
      sortOrder: account.sort_order,
      archivedAt: archived,
    })
  }

  // 分类：先一级再二级
  const categoryById = new Map(existing.categories.map((row) => [row.id, row]))
  const kindOf = new Map<string, CategoryKind>(existing.categories.map((row) => [row.id, row.kind]))
  const activeKey = (kind: string, parentId: string | null, name: string) => `${kind}|${parentId ?? ''}|${nameKey(name)}`
  const activeByKey = new Map<string, string>()
  for (const row of existing.categories) {
    if (!row.archived) activeByKey.set(activeKey(row.kind, row.parentId, row.name), row.id)
  }

  const backupById = new Map(backup.categories.map((row) => [row.id, row]))
  const roots = backup.categories.filter((row) => !row.parent_id)
  const children = backup.categories.filter((row) => row.parent_id)

  const placeCategory = (category: RestoreCatalogInput['categories'][number], parentId: string | null): void => {
    if (categoryById.has(category.id)) {
      plan.categoryIds[category.id] = category.id
      return
    }
    const archived = archivedDate(category.archived_at)
    const key = activeKey(category.kind, parentId, category.name)
    const match = archived === null ? activeByKey.get(key) : undefined
    if (match) {
      plan.categoryIds[category.id] = match
      return
    }
    plan.categoryIds[category.id] = category.id
    kindOf.set(category.id, category.kind)
    if (archived === null) activeByKey.set(key, category.id)
    plan.categoryInserts.push({
      id: category.id,
      parentId,
      kind: category.kind,
      name: category.name,
      // 只有一级分类带图标
      icon: parentId === null ? (category.icon ?? null) : null,
      sortOrder: category.sort_order,
      isSystem: false,
      archivedAt: archived,
    })
  }

  for (const root of roots) placeCategory(root, null)
  for (const child of children) {
    const parent = backupById.get(child.parent_id!)
    const parentId = plan.categoryIds[child.parent_id!]
    // 只支持两级，且父子类型必须一致
    if (!parent || parent.parent_id || !parentId || kindOf.get(parentId) !== child.kind) continue
    placeCategory(child, parentId)
  }

  // 周期规则：保留水位线，恢复后不会重复补记已有流水
  const existingRules = new Set(existing.ruleIds)
  const mapAccount = (id: string | null | undefined) => (id ? plan.accountIds[id] ?? undefined : null)
  for (const rule of backup.recurringRules) {
    if (existingRules.has(rule.id)) {
      plan.ruleIds[rule.id] = rule.id
      continue
    }
    const categoryId = rule.category_id ? plan.categoryIds[rule.category_id] : null
    const accountId = mapAccount(rule.account_id)
    const toAccountId = mapAccount(rule.to_account_id)
    if (categoryId === undefined || accountId === undefined || toAccountId === undefined) continue
    if (categoryId !== null && kindOf.get(categoryId) !== rule.kind) continue
    if (!validShape({ kind: rule.kind, categoryId, accountId, toAccountId })) continue
    if (rule.frequency === 'monthly' && rule.day_of_month == null) continue
    if (rule.frequency === 'weekly' && rule.day_of_week == null) continue
    if (rule.ends_on && rule.ends_on < rule.starts_on) continue

    plan.ruleIds[rule.id] = rule.id
    plan.ruleInserts.push({
      id: rule.id,
      kind: rule.kind,
      amountCents: rule.amount_cents,
      categoryId,
      accountId,
      toAccountId,
      note: rule.note,
      frequency: rule.frequency,
      intervalCount: rule.interval_count,
      dayOfMonth: rule.day_of_month ?? null,
      dayOfWeek: rule.day_of_week ?? null,
      startsOn: rule.starts_on,
      endsOn: rule.ends_on ?? null,
      lastGeneratedOn: rule.last_generated_on ?? null,
      isActive: rule.is_active,
    })
  }

  // 预算：只补缺失的月份与分类，不覆盖现有金额
  const budgetKey = (month: string, categoryId: string | null) => `${month}|${categoryId ?? ''}`
  const budgetTaken = new Set(existing.budgets.map((row) => budgetKey(row.periodMonth, row.categoryId)))
  for (const budget of backup.budgets) {
    if (!budget.period_month.endsWith('-01')) continue
    let categoryId: string | null = null
    if (budget.category_id) {
      const mapped = plan.categoryIds[budget.category_id]
      const category = mapped ? (categoryById.get(mapped) ?? plan.categoryInserts.find((row) => row.id === mapped)) : undefined
      // 预算只设在一级支出分类上
      if (!mapped || !category || category.kind !== 'expense' || (category.parentId ?? null) !== null) continue
      categoryId = mapped
    }
    const key = budgetKey(budget.period_month, categoryId)
    if (budgetTaken.has(key)) continue
    budgetTaken.add(key)
    plan.budgetInserts.push({ periodMonth: budget.period_month, categoryId, amountCents: budget.amount_cents })
  }

  return plan
}

export interface TransactionRefs {
  categoryKinds: Map<string, CategoryKind>
  accountIds: Set<string>
  ruleIds: Set<string>
}

/** 过滤出可以安全写入的流水；规则已不存在时保留流水但解除关联。 */
export function planTransactionRestore(
  items: RestoreTransactionsInput['items'],
  refs: TransactionRefs,
): { rows: NewTransaction[]; skipped: number } {
  const rows: NewTransaction[] = []
  const seen = new Set<string>()
  let skipped = 0

  for (const item of items) {
    const categoryId = item.kind === 'transfer' ? null : item.categoryId
    const toAccountId = item.kind === 'transfer' ? item.toAccountId : null
    const ok = !seen.has(item.id)
      && (categoryId === null || refs.categoryKinds.get(categoryId) === item.kind)
      && (item.accountId === null || refs.accountIds.has(item.accountId))
      && (toAccountId === null || refs.accountIds.has(toAccountId))
      && validShape({ kind: item.kind, categoryId, accountId: item.accountId, toAccountId })
    if (!ok) {
      skipped += 1
      continue
    }
    seen.add(item.id)
    rows.push({
      id: item.id,
      kind: item.kind,
      amountCents: item.amountCents,
      occurredOn: item.occurredOn,
      note: item.note,
      categoryId,
      accountId: item.accountId,
      toAccountId,
      recurringRuleId: item.recurringRuleId && refs.ruleIds.has(item.recurringRuleId) ? item.recurringRuleId : null,
    })
  }

  return { rows, skipped }
}
