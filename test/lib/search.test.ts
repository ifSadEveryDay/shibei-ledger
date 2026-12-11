// @vitest-environment node
import 'fake-indexeddb/auto'
import { beforeEach, afterEach, describe, expect, test, vi } from 'vitest'
import type { TransactionDto } from '@shared/contracts'
import { hasSearchFilter, keywordAmountCents, matchesSearch } from '@shared/search'
import { localDb } from '@/lib/offline-db'
import { localQueries } from '@/lib/offline'

const base: TransactionDto = {
  id: 't1', kind: 'expense', amountCents: 2850, occurredOn: '2026-12-03', note: '美团外卖 · 黄焖鸡', tags: [],
  categoryId: 'lunch', categoryName: '午餐', parentCategoryId: 'food', parentCategoryName: '餐饮',
  categoryIcon: 'Utensils', accountId: 'wx', accountName: '微信钱包', toAccountId: null, toAccountName: null,
  recurringRuleId: null, createdAt: '2026-12-03T04:00:00.000Z',
}

describe('matchesSearch', () => {
  test('关键词匹配备注、子分类、父分类与账户，不区分大小写', () => {
    expect(matchesSearch(base, { q: '黄焖' })).toBe(true)
    expect(matchesSearch(base, { q: '午餐' })).toBe(true)
    expect(matchesSearch(base, { q: '餐饮' })).toBe(true)
    expect(matchesSearch(base, { q: '微信' })).toBe(true)
    expect(matchesSearch({ ...base, note: 'Starbucks' }, { q: 'starbucks' })).toBe(true)
    expect(matchesSearch(base, { q: '打车' })).toBe(false)
    expect(matchesSearch(base, { q: '   ' })).toBe(true)
  })

  test('数字关键词按金额精确匹配，也保留文字匹配', () => {
    expect(keywordAmountCents('28.5')).toBe(2850)
    expect(keywordAmountCents('28')).toBe(2800)
    expect(keywordAmountCents('28.555')).toBeNull()
    expect(matchesSearch(base, { q: '28.50' })).toBe(true)
    expect(matchesSearch(base, { q: '28' })).toBe(false)
    expect(matchesSearch({ ...base, note: '2号线' }, { q: '2' })).toBe(true)
  })

  test('类型、分类（含子分类）、账户（含转入）与金额区间', () => {
    expect(matchesSearch(base, { kind: 'income' })).toBe(false)
    expect(matchesSearch(base, { categoryId: 'food' })).toBe(true)
    expect(matchesSearch(base, { categoryId: 'lunch' })).toBe(true)
    expect(matchesSearch(base, { categoryId: 'taxi' })).toBe(false)
    expect(matchesSearch({ ...base, kind: 'transfer', accountId: 'bank', toAccountId: 'wx' }, { accountId: 'wx' })).toBe(true)
    expect(matchesSearch(base, { minCents: 2850, maxCents: 2850 })).toBe(true)
    expect(matchesSearch(base, { minCents: 3000 })).toBe(false)
  })

  test('hasSearchFilter 忽略空白关键词', () => {
    expect(hasSearchFilter({})).toBe(false)
    expect(hasSearchFilter({ q: '  ' })).toBe(false)
    expect(hasSearchFilter({ kind: 'expense' })).toBe(true)
  })
})

describe('本机流水搜索', () => {
  beforeEach(async () => {
    vi.stubGlobal('navigator', { onLine: false })
    await localDb.transaction('rw', localDb.tables, async () => {
      for (const table of localDb.tables) await table.clear()
      await localDb.categories.bulkPut([
        { id: 'food', name: '餐饮', kind: 'expense', parentId: null, icon: 'Utensils', sortOrder: 0, isSystem: false, archived: false },
        { id: 'lunch', name: '午餐', kind: 'expense', parentId: 'food', icon: null, sortOrder: 0, isSystem: false, archived: false },
      ])
      await localDb.accounts.put({
        id: 'wx', name: '微信钱包', kind: 'ewallet', icon: 'Wallet', initialBalanceCents: 0, balanceCents: 0,
        includeInNetWorth: true, sortOrder: 0, archived: false, transactionCount: 0,
      })
      await localDb.transactions.bulkPut([
        base,
        { ...base, id: 't2', occurredOn: '2026-11-20', note: '瑞幸', amountCents: 990, categoryId: 'food' },
        { ...base, id: 't3', occurredOn: '2026-12-05', kind: 'income', note: '退款 黄焖鸡', categoryId: null },
      ])
      await localDb.meta.bulkPut([{ key: 'session', value: 's' }, { key: 'ready', value: 'r' }])
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  test('跨月范围内按关键词与类型过滤，原有月份查询不受影响', async () => {
    const hits = await localQueries.transactions({ from: '2026-11-01', to: '2026-12-31', q: '黄焖鸡', kind: 'expense' })
    expect(hits!.days.flatMap((day) => day.items.map((item) => item.id))).toEqual(['t1'])
    expect(hits!.totalCount).toBe(1)

    const byCategory = await localQueries.transactions({ from: '2026-11-01', to: '2026-12-31', categoryId: 'food' })
    expect(byCategory!.totalCount).toBe(2)

    const month = await localQueries.transactions({ month: '2026-12' })
    expect(month!.totalCount).toBe(2)
  })
})
