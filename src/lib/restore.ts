/** 解析拾贝导出的 JSON 备份，并把流水映射到恢复后的账户与分类 ID。 */
import type { RestoreCatalogResponse } from '@shared/contracts'
import { TRANSACTION_KINDS, type TransactionKind } from '@shared/domain'

export const RESTORE_BATCH_SIZE = 500

interface BackupAccount { id: string; name: string; [key: string]: unknown }
interface BackupCategory { id: string; name: string; kind: string; parent_id: string | null; [key: string]: unknown }

export interface BackupTransaction {
  id: string
  kind: TransactionKind
  amountCents: number
  occurredOn: string
  note: string
  categoryId?: string | null
  accountId?: string | null
  toAccountId?: string | null
  category: string | null
  parentCategory: string | null
  account: string | null
  toAccount: string | null
  recurringRuleId: string | null
}

export interface ParsedBackup {
  version: number
  exportedAt: string | null
  catalog: {
    accounts: BackupAccount[]
    categories: BackupCategory[]
    recurringRules: unknown[]
    budgets: unknown[]
  }
  transactions: BackupTransaction[]
}

export interface RestoreItem {
  id: string
  kind: TransactionKind
  amountCents: number
  occurredOn: string
  note: string
  categoryId: string | null
  accountId: string | null
  toAccountId: string | null
  recurringRuleId: string | null
}

export class BackupFormatError extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null)

function array(value: unknown, label: string): unknown[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new BackupFormatError(`备份文件的 ${label} 不是列表。`)
  return value
}

export function parseBackup(text: string): ParsedBackup {
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new BackupFormatError('文件不是有效的 JSON。')
  }
  if (!isObject(data) || !isObject(data._meta) || data._meta.app !== '拾贝记账') {
    throw new BackupFormatError('这不是拾贝记账导出的备份文件。')
  }
  const meta = data._meta
  const version = typeof meta.version === 'number' ? meta.version : 0
  if (version < 1 || version > 2) throw new BackupFormatError(`不支持的备份版本：${String(meta.version)}`)
  if (meta.amountUnit !== 'cent') throw new BackupFormatError('备份的金额单位不是分，无法恢复。')

  const accounts = array(data.accounts, 'accounts').filter(isObject) as BackupAccount[]
  const categories = array(data.categories, 'categories').filter(isObject) as BackupCategory[]
  const transactions: BackupTransaction[] = []
  for (const raw of array(data.transactions, 'transactions')) {
    if (!isObject(raw)) continue
    const kind = str(raw.kind)
    if (!kind || !(TRANSACTION_KINDS as readonly string[]).includes(kind)) continue
    if (typeof raw.amountCents !== 'number' || typeof raw.id !== 'string' || typeof raw.occurredOn !== 'string') continue
    transactions.push({
      id: raw.id,
      kind: kind as TransactionKind,
      amountCents: raw.amountCents,
      occurredOn: raw.occurredOn,
      note: str(raw.note) ?? '',
      categoryId: str(raw.categoryId),
      accountId: str(raw.accountId),
      toAccountId: str(raw.toAccountId),
      category: str(raw.category),
      parentCategory: str(raw.parentCategory),
      account: str(raw.account),
      toAccount: str(raw.toAccount),
      recurringRuleId: str(raw.recurringRuleId),
    })
  }

  return {
    version,
    exportedAt: str(meta.exportedAt),
    catalog: {
      accounts,
      categories,
      recurringRules: array(data.recurringRules, 'recurringRules'),
      budgets: array(data.budgets, 'budgets'),
    },
    transactions,
  }
}

/** v2 备份按 ID 映射；v1 只有名称，按备份内的分类树与账户名找回原 ID 再映射。 */
export function mapBackupTransactions(backup: ParsedBackup, maps: RestoreCatalogResponse): RestoreItem[] {
  const categoryById = new Map(backup.catalog.categories.map((row) => [row.id, row]))
  const accountIdByName = new Map<string, string>()
  for (const row of backup.catalog.accounts) {
    if (!accountIdByName.has(row.name)) accountIdByName.set(row.name, row.id)
  }

  const categoryIdByNames = (txn: BackupTransaction): string | null => {
    if (!txn.category) return null
    const found = backup.catalog.categories.find((row) => {
      if (row.name !== txn.category || row.kind !== txn.kind) return false
      const parent = row.parent_id ? categoryById.get(row.parent_id) : null
      return txn.parentCategory ? parent?.name === txn.parentCategory : !row.parent_id
    })
    return found?.id ?? null
  }

  const mapAccount = (id: string | null | undefined, name: string | null): string | null => {
    const source = id ?? (name ? accountIdByName.get(name) ?? null : null)
    return source ? maps.accountIds[source] ?? null : null
  }

  return backup.transactions.map((txn) => {
    const sourceCategory = txn.categoryId !== undefined && txn.categoryId !== null ? txn.categoryId : categoryIdByNames(txn)
    return {
      id: txn.id,
      kind: txn.kind,
      amountCents: txn.amountCents,
      occurredOn: txn.occurredOn,
      note: txn.note,
      categoryId: txn.kind === 'transfer' || !sourceCategory ? null : maps.categoryIds[sourceCategory] ?? null,
      accountId: mapAccount(txn.accountId, txn.account),
      toAccountId: txn.kind === 'transfer' ? mapAccount(txn.toAccountId, txn.toAccount) : null,
      recurringRuleId: txn.recurringRuleId ? maps.ruleIds[txn.recurringRuleId] ?? null : null,
    }
  })
}

export function chunk<T>(items: T[], size = RESTORE_BATCH_SIZE): T[][] {
  const result: T[][] = []
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size))
  return result
}
