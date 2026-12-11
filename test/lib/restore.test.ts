// @vitest-environment node
import { describe, expect, test } from 'vitest'
import { planCatalogRestore, planTransactionRestore, type ExistingCatalog } from '../../server/_lib/restore.ts'
import { restoreCatalogSchema, restoreSchema } from '../../server/_lib/validators.ts'
import { BackupFormatError, chunk, mapBackupTransactions, parseBackup } from '@/lib/restore'

const A_CASH = '00000000-0000-4000-8000-000000000001'
const A_BANK = '00000000-0000-4000-8000-000000000002'
const C_FOOD = '00000000-0000-4000-8000-000000000011'
const C_LUNCH = '00000000-0000-4000-8000-000000000012'
const C_PET = '00000000-0000-4000-8000-000000000013'
const C_SALARY = '00000000-0000-4000-8000-000000000014'
const R_RENT = '00000000-0000-4000-8000-000000000021'
const T1 = '00000000-0000-4000-8000-000000000031'
const T2 = '00000000-0000-4000-8000-000000000032'
const T3 = '00000000-0000-4000-8000-000000000033'

const SEED_CASH = '10000000-0000-4000-8000-000000000001'
const SEED_FOOD = '10000000-0000-4000-8000-000000000011'
const SEED_LUNCH = '10000000-0000-4000-8000-000000000012'

/** 与 GET /api/export?format=json 的结构一致（neon 把 bigint 读成字符串）。 */
function backupFile(version = 2) {
  return {
    _meta: { app: '拾贝记账', version, exportedAt: '2026-12-01T00:00:00.000Z', amountUnit: 'cent' },
    accounts: [
      { id: A_CASH, name: '现金', kind: 'cash', icon: 'Banknote', initial_balance_cents: '5000', include_in_net_worth: true, sort_order: 0, archived_at: null },
      { id: A_BANK, name: '招行', kind: 'debit', icon: 'Landmark', initial_balance_cents: '100000', include_in_net_worth: true, sort_order: 1, archived_at: null },
    ],
    categories: [
      { id: C_FOOD, name: '餐饮', kind: 'expense', parent_id: null, icon: 'Utensils', sort_order: 0, is_system: true, archived_at: null },
      { id: C_LUNCH, name: '午餐', kind: 'expense', parent_id: C_FOOD, icon: null, sort_order: 0, is_system: true, archived_at: null },
      { id: C_PET, name: '宠物', kind: 'expense', parent_id: null, icon: 'PawPrint', sort_order: 5, is_system: false, archived_at: null },
      { id: C_SALARY, name: '工资', kind: 'income', parent_id: null, icon: 'Wallet', sort_order: 0, is_system: true, archived_at: null },
    ],
    budgets: [
      { id: 'b1', period_month: '2026-11-01', category_id: null, amount_cents: '300000' },
      { id: 'b2', period_month: '2026-11-01', category_id: C_LUNCH, amount_cents: '1000' },
    ],
    recurringRules: [
      {
        id: R_RENT, kind: 'expense', amount_cents: '200000', category_id: C_PET, account_id: A_BANK, to_account_id: null,
        note: '房租', frequency: 'monthly', interval_count: 1, day_of_month: 5, day_of_week: null,
        starts_on: '2026-01-05', ends_on: null, last_generated_on: '2026-11-05', is_active: true,
      },
    ],
    transactions: [
      {
        id: T1, kind: 'expense', amountCents: 2800, occurredOn: '2026-11-02', note: '黄焖鸡',
        ...(version >= 2 ? { categoryId: C_LUNCH, accountId: A_CASH, toAccountId: null } : {}),
        category: '午餐', parentCategory: '餐饮', account: '现金', toAccount: null, recurringRuleId: null,
        createdAt: '2026-11-02 12:00:00',
      },
      {
        id: T2, kind: 'transfer', amountCents: 10000, occurredOn: '2026-11-03', note: '',
        ...(version >= 2 ? { categoryId: null, accountId: A_BANK, toAccountId: A_CASH } : {}),
        category: null, parentCategory: null, account: '招行', toAccount: '现金', recurringRuleId: null,
        createdAt: '2026-11-03 12:00:00',
      },
      {
        id: T3, kind: 'expense', amountCents: 200000, occurredOn: '2026-11-05', note: '房租',
        ...(version >= 2 ? { categoryId: C_PET, accountId: A_BANK, toAccountId: null } : {}),
        category: '宠物', parentCategory: null, account: '招行', toAccount: null, recurringRuleId: R_RENT,
        createdAt: '2026-11-05 01:00:00',
      },
    ],
  }
}

/** 新部署：只有预置的现金账户与餐饮分类，ID 与备份不同 */
const freshDeployment: ExistingCatalog = {
  accounts: [{ id: SEED_CASH, name: '现金', archived: false, txnCount: 0 }],
  categories: [
    { id: SEED_FOOD, name: '餐饮', kind: 'expense', parentId: null, archived: false },
    { id: SEED_LUNCH, name: '午餐', kind: 'expense', parentId: SEED_FOOD, archived: false },
  ],
  ruleIds: [],
  budgets: [{ periodMonth: '2026-11-01', categoryId: null }],
}

function catalogInput(version = 2) {
  const file = backupFile(version)
  return restoreCatalogSchema.parse({
    step: 'catalog',
    accounts: file.accounts,
    categories: file.categories,
    recurringRules: file.recurringRules,
    budgets: file.budgets,
  })
}

describe('planCatalogRestore', () => {
  test('同名预置项合并到现有 ID，其余用备份 ID 新建', () => {
    const plan = planCatalogRestore(catalogInput(), freshDeployment)

    expect(plan.accountIds).toEqual({ [A_CASH]: SEED_CASH, [A_BANK]: A_BANK })
    expect(plan.accountInserts.map((row) => row.id)).toEqual([A_BANK])
    expect(plan.accountInserts[0]!.initialBalanceCents).toBe(100000)
    // 预置现金账户还没有流水，带入备份的初始余额
    expect(plan.accountUpdates).toEqual([{ id: SEED_CASH, initialBalanceCents: 5000, includeInNetWorth: true }])

    expect(plan.categoryIds).toEqual({
      [C_FOOD]: SEED_FOOD, [C_LUNCH]: SEED_LUNCH, [C_PET]: C_PET, [C_SALARY]: C_SALARY,
    })
    expect(plan.categoryInserts.map((row) => row.id)).toEqual([C_PET, C_SALARY])
    expect(plan.categoryInserts.every((row) => row.isSystem === false)).toBe(true)
  })

  test('周期规则保留水位线；预算只补缺且只给一级支出分类', () => {
    const plan = planCatalogRestore(catalogInput(), freshDeployment)
    expect(plan.ruleInserts).toHaveLength(1)
    expect(plan.ruleInserts[0]).toMatchObject({ id: R_RENT, categoryId: C_PET, accountId: A_BANK, lastGeneratedOn: '2026-11-05' })
    // 总预算已存在、午餐是二级分类：都不写入
    expect(plan.budgetInserts).toEqual([])
  })

  test('已有流水的同名账户不改余额；重复恢复全部按 ID 命中', () => {
    const used = { ...freshDeployment, accounts: [{ id: SEED_CASH, name: '现金', archived: false, txnCount: 3 }] }
    expect(planCatalogRestore(catalogInput(), used).accountUpdates).toEqual([])

    const first = planCatalogRestore(catalogInput(), freshDeployment)
    const afterFirst: ExistingCatalog = {
      accounts: [
        ...freshDeployment.accounts,
        ...first.accountInserts.map((row) => ({ id: row.id!, name: row.name, archived: false, txnCount: 0 })),
      ],
      categories: [
        ...freshDeployment.categories,
        ...first.categoryInserts.map((row) => ({ id: row.id!, name: row.name, kind: row.kind, parentId: row.parentId ?? null, archived: false })),
      ],
      ruleIds: first.ruleInserts.map((row) => row.id!),
      budgets: freshDeployment.budgets,
    }
    const second = planCatalogRestore(catalogInput(), afterFirst)
    expect(second.accountInserts).toEqual([])
    expect(second.categoryInserts).toEqual([])
    expect(second.ruleInserts).toEqual([])
    expect(second.accountIds).toEqual(first.accountIds)
  })

  test('引用缺失或形态不合法的规则被跳过', () => {
    const input = catalogInput()
    input.recurringRules[0]!.account_id = '99999999-0000-4000-8000-000000000000'
    expect(planCatalogRestore(input, freshDeployment).ruleInserts).toEqual([])
  })
})

describe('planTransactionRestore', () => {
  const refs = {
    categoryKinds: new Map([[SEED_LUNCH, 'expense' as const], [C_SALARY, 'income' as const]]),
    accountIds: new Set([SEED_CASH, A_BANK]),
    ruleIds: new Set<string>(),
  }

  test('跳过类型不符、账户缺失与转账形态错误的记录；规则缺失时解除关联', () => {
    const { rows, skipped } = planTransactionRestore([
      { id: T1, kind: 'expense', amountCents: 2800, occurredOn: '2026-11-02', note: '', categoryId: SEED_LUNCH, accountId: SEED_CASH, toAccountId: null, recurringRuleId: R_RENT },
      { id: T2, kind: 'income', amountCents: 100, occurredOn: '2026-11-02', note: '', categoryId: SEED_LUNCH, accountId: null, toAccountId: null, recurringRuleId: null },
      { id: T3, kind: 'transfer', amountCents: 100, occurredOn: '2026-11-02', note: '', categoryId: null, accountId: A_BANK, toAccountId: null, recurringRuleId: null },
      { id: T1, kind: 'expense', amountCents: 2800, occurredOn: '2026-11-02', note: '', categoryId: null, accountId: null, toAccountId: null, recurringRuleId: null },
    ], refs)
    expect(rows.map((row) => row.id)).toEqual([T1])
    expect(rows[0]!.recurringRuleId).toBeNull()
    expect(skipped).toBe(3)
  })
})

describe('客户端备份解析与映射', () => {
  test('拒绝非拾贝文件与金额单位不符的文件', () => {
    expect(() => parseBackup('not json')).toThrow(BackupFormatError)
    expect(() => parseBackup(JSON.stringify({ hello: 1 }))).toThrow(/不是拾贝记账/)
    expect(() => parseBackup(JSON.stringify({ _meta: { app: '拾贝记账', version: 2, amountUnit: 'yuan' } }))).toThrow(/金额单位/)
  })

  for (const version of [1, 2]) {
    test(`v${version} 备份映射到恢复后的 ID`, () => {
      const backup = parseBackup(`\uFEFF${JSON.stringify(backupFile(version))}`)
      const plan = planCatalogRestore(catalogInput(version), freshDeployment)
      const items = mapBackupTransactions(backup, {
        accountIds: plan.accountIds,
        categoryIds: plan.categoryIds,
        ruleIds: plan.ruleIds,
        created: { accounts: 0, categories: 0, rules: 0, budgets: 0 },
      })
      expect(items).toEqual([
        expect.objectContaining({ id: T1, categoryId: SEED_LUNCH, accountId: SEED_CASH, toAccountId: null }),
        expect.objectContaining({ id: T2, categoryId: null, accountId: A_BANK, toAccountId: SEED_CASH }),
        expect.objectContaining({ id: T3, categoryId: C_PET, accountId: A_BANK, recurringRuleId: R_RENT }),
      ])
      // 映射后的流水能通过服务端校验
      expect(restoreSchema.safeParse({ step: 'transactions', items }).success).toBe(true)
    })
  }

  test('分批大小为 500', () => {
    expect(chunk(Array.from({ length: 1201 }, (_, i) => i)).map((part) => part.length)).toEqual([500, 500, 201])
  })
})
