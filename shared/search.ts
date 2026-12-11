/** 流水搜索的匹配规则，本机缓存与服务端 SQL 按同一口径实现。 */
import type { TransactionDto } from './contracts.ts'
import type { TransactionKind } from './domain.ts'

export interface TransactionSearch {
  /** 关键词：匹配备注、分类、父分类与账户名，不区分大小写；纯数字时也按金额精确匹配。 */
  q?: string
  kind?: TransactionKind
  categoryId?: string
  accountId?: string
  /** 金额区间（分），含端点 */
  minCents?: number
  maxCents?: number
}

/** 「28」「28.5」「28.50」都按元解析为分；其他文本返回 null。 */
export function keywordAmountCents(q: string): number | null {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(q.trim())
  if (!match) return null
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}

export function normalizeKeyword(q: string | undefined): string {
  return (q ?? '').trim().toLowerCase()
}

export function matchesSearch(row: TransactionDto, search: TransactionSearch): boolean {
  if (search.kind && row.kind !== search.kind) return false
  if (search.categoryId && row.categoryId !== search.categoryId && row.parentCategoryId !== search.categoryId) {
    return false
  }
  if (search.accountId && row.accountId !== search.accountId && row.toAccountId !== search.accountId) return false
  if (search.minCents !== undefined && row.amountCents < search.minCents) return false
  if (search.maxCents !== undefined && row.amountCents > search.maxCents) return false

  const keyword = normalizeKeyword(search.q)
  if (keyword === '') return true

  const amount = keywordAmountCents(keyword)
  if (amount !== null && row.amountCents === amount) return true

  return [row.note, row.categoryName, row.parentCategoryName, row.accountName, row.toAccountName]
    .some((text) => text !== null && text.toLowerCase().includes(keyword))
}

export function hasSearchFilter(search: TransactionSearch): boolean {
  return normalizeKeyword(search.q) !== ''
    || search.kind !== undefined
    || search.categoryId !== undefined
    || search.accountId !== undefined
    || search.minCents !== undefined
    || search.maxCents !== undefined
}
