// @vitest-environment node
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import type { BillImportRow } from '../../shared/contracts.ts'
import {
  buildImportRows,
  dropDuplicates,
  importNote,
  importTransactionId,
  isImportedId,
} from '../../server/_lib/bill-import.ts'
import { billImportSchema } from '../../server/_lib/validators.ts'
import type { OcrAccountOption, OcrCategoryOption } from '../../server/_lib/ocr-bill.ts'
import { resolveApiRoute } from '../../server/router.ts'
import importHandler from '../../server/import.ts'

const categories: OcrCategoryOption[] = [
  { id: 'dining', name: '餐饮', kind: 'expense' as const, parentId: null, seedKey: 'expense.dining' },
  { id: 'transport', name: '交通', kind: 'expense' as const, parentId: null, seedKey: 'expense.transport' },
  { id: 'social', name: '人情', kind: 'expense' as const, parentId: null, seedKey: 'expense.social' },
  { id: 'other', name: '其他', kind: 'expense' as const, parentId: null, seedKey: 'expense.other' },
  { id: 'income-social', name: '人情', kind: 'income' as const, parentId: null, seedKey: 'income.social' },
  { id: 'income-other', name: '其他', kind: 'income' as const, parentId: null, seedKey: 'income.other' },
]
const accounts: OcrAccountOption[] = [
  { id: 'wx', name: '微信钱包', kind: 'ewallet', seedKey: 'account.wechat' },
  { id: 'ali', name: '支付宝', kind: 'ewallet', seedKey: 'account.alipay' },
  { id: 'cmb', name: '招商银行', kind: 'debit', seedKey: null },
]

const row = (patch: Partial<BillImportRow>): BillImportRow => ({
  externalId: '4200001234', kind: 'expense', amountCents: 2850, occurredOn: '2026-11-30',
  counterparty: '美团', item: '外卖 黄焖鸡', method: '零钱', hint: '商户消费', ...patch,
})

describe('导入 ID', () => {
  test('同一来源与单号得到同一个合法的 UUIDv8', () => {
    const id = importTransactionId('wechat', '4200001234')
    expect(id).toBe(importTransactionId('wechat', '4200001234'))
    expect(id).not.toBe(importTransactionId('alipay', '4200001234'))
    expect(z.uuid().safeParse(id).success).toBe(true)
    expect(isImportedId(id)).toBe(true)
    expect(isImportedId(crypto.randomUUID())).toBe(false)
  })
})

describe('buildImportRows', () => {
  const ctx = { source: 'wechat' as const, categories, accounts, history: new Map<string, { kind: string; categoryId: string }>() }

  test('备注由交易对方与商品组成，重复时只写一次', () => {
    expect(importNote({ counterparty: '美团', item: '黄焖鸡' })).toBe('美团 · 黄焖鸡')
    expect(importNote({ counterparty: '张三', item: '张三' })).toBe('张三')
    expect(importNote({ counterparty: '', item: '' })).toBe('')
  })

  test('关键词推断分类；支付方式匹配账户，零钱回退到微信钱包', () => {
    const [meal, taxi, red, bank] = buildImportRows([
      row({}),
      row({ externalId: '2', counterparty: '滴滴出行', item: '快车' }),
      row({ externalId: '3', kind: 'income', counterparty: '张三', item: '', hint: '微信红包' }),
      row({ externalId: '4', counterparty: '某店', item: '杂物', hint: '', method: '招商银行储蓄卡(1234)' }),
    ], ctx)
    expect(meal).toMatchObject({ categoryId: 'dining', accountId: 'wx', note: '美团 · 外卖 黄焖鸡', toAccountId: null })
    expect(taxi!.categoryId).toBe('transport')
    expect(red).toMatchObject({ kind: 'income', categoryId: 'income-social' })
    expect(bank).toMatchObject({ categoryId: 'other', accountId: 'cmb' })
  })

  test('同一交易对方的历史分类优先，类型不同时不沿用', () => {
    const history = new Map([['某店', { kind: 'expense', categoryId: 'social' }]])
    const [expense, income] = buildImportRows([
      row({ counterparty: '某店', item: '' }),
      row({ externalId: '9', kind: 'income', counterparty: '某店', item: '', hint: '' }),
    ], { ...ctx, history })
    expect(expense!.categoryId).toBe('social')
    expect(income!.categoryId).toBe('income-other')
  })

  test('支付宝来源回退到支付宝账户', () => {
    const [ali] = buildImportRows([row({ method: '' })], { ...ctx, source: 'alipay' })
    expect(ali!.accountId).toBe('ali')
  })
})

describe('dropDuplicates', () => {
  test('每笔已有的手动记录只抵消一笔导入记录，导入记录不参与抵消', () => {
    const rows = buildImportRows([
      row({ externalId: 'a' }),
      row({ externalId: 'b' }),
      row({ externalId: 'c', amountCents: 100 }),
    ], { source: 'wechat', categories, accounts, history: new Map<string, { kind: string; categoryId: string }>() })
    const existing = [
      { id: crypto.randomUUID(), kind: 'expense', amountCents: 2850, occurredOn: '2026-11-30' },
      { id: importTransactionId('wechat', 'old'), kind: 'expense', amountCents: 100, occurredOn: '2026-11-30' },
      { id: crypto.randomUUID(), kind: 'income', amountCents: 100, occurredOn: '2026-11-30' },
    ]
    const result = dropDuplicates(rows, existing)
    expect(result.duplicates).toBe(1)
    expect(result.rows.map((r) => r.amountCents)).toEqual([2850, 100])
  })
})

describe('接口校验', () => {
  test('路由已注册；单批最多 500 笔且只接受收支', () => {
    expect(resolveApiRoute('/api/import')?.handler).toBe(importHandler)
    expect(billImportSchema.safeParse({ source: 'wechat', rows: Array.from({ length: 501 }, () => row({})) }).success).toBe(false)
    expect(billImportSchema.safeParse({ source: 'wechat', rows: [{ ...row({}), kind: 'transfer' }] }).success).toBe(false)
    expect(billImportSchema.safeParse({ source: 'qq', rows: [row({})] }).success).toBe(false)
    expect(billImportSchema.safeParse({ source: 'alipay', rows: [row({})] }).success).toBe(true)
  })
})
