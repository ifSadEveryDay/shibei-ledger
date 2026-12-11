/**
 * 账单导入的匹配规则。
 *
 * - ID：由平台与交易单号派生的 UUIDv8，重复导入同一文件命中同一 ID 后跳过。
 * - 去重：与已有的非导入记录（手动、自动记账）同日、同类型、同金额时视为同一笔，一笔只抵消一次。
 * - 分类：先看同一交易对方的历史分类，再看平台分类与关键词，最后归入「其他」。
 * - 账户：按支付方式匹配，匹配不到时用平台钱包账户。
 */
import { createHash } from 'node:crypto'
import type { BillImportRow, BillSource } from '../../shared/contracts.ts'
import type { NewTransaction } from '../../db/schema.ts'
import {
  buildCategoryCatalog,
  matchAccountByPaymentChannel,
  resolveCategory,
  type OcrAccountOption,
  type OcrCategoryOption,
} from './ocr-bill.ts'

/** 版本位为 8 的 UUID，标识导入生成的记录。 */
export function importTransactionId(source: BillSource, externalId: string): string {
  const hex = createHash('sha256').update(`${source}:${externalId}`, 'utf8').digest('hex').slice(0, 32).split('')
  hex[12] = '8'
  hex[16] = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)
  const s = hex.join('')
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
}

export function isImportedId(id: string): boolean {
  return id[14] === '8'
}

export function importNote(row: Pick<BillImportRow, 'counterparty' | 'item'>): string {
  const parts = [row.counterparty, row.item !== row.counterparty ? row.item : '']
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.join(' · ').slice(0, 60)
}

/** 备注第一段是交易对方，与自动记账「商户 · 商品」的写法一致。 */
export function counterpartyOf(note: string): string {
  return note.split(' · ')[0]!.trim()
}

/** 平台分类与常见商户关键词对应的预置一级分类。 */
const HINT_RULES: Array<{ re: RegExp; seedKey: string }> = [
  { re: /餐饮|美食|外卖|饿了么|肯德基|麦当劳|瑞幸|星巴克|咖啡|奶茶|蜜雪|喜茶|餐厅|饭|面馆/, seedKey: 'expense.dining' },
  { re: /交通|出行|滴滴|打车|高德|地铁|公交|铁路|12306|航空|机票|加油|停车|单车|骑行|ETC/i, seedKey: 'expense.transport' },
  { re: /水费|电费|燃气|物业|房租|住房|宽带|话费|充值缴费/, seedKey: 'expense.housing' },
  { re: /医疗|医院|药|诊所|体检/, seedKey: 'expense.medical' },
  { re: /教育|培训|课程|书店|图书/, seedKey: 'expense.education' },
  { re: /娱乐|休闲|电影|游戏|KTV|会员|视频|音乐|酒店|旅游|门票/i, seedKey: 'expense.entertainment' },
  { re: /红包|转账|亲友|人情/, seedKey: 'expense.social' },
  { re: /日用|百货|超市|服饰|数码|电器|美容|美发|购物|淘宝|京东|拼多多|天猫/, seedKey: 'expense.shopping' },
]

const INCOME_RULES: Array<{ re: RegExp; seedKey: string }> = [
  { re: /工资|薪/, seedKey: 'income.salary' },
  { re: /理财|收益|利息|基金|余额宝/, seedKey: 'income.investment' },
  { re: /红包|转账/, seedKey: 'income.social' },
]

export interface ImportContext {
  source: BillSource
  categories: readonly OcrCategoryOption[]
  accounts: readonly OcrAccountOption[]
  /** 交易对方 → 最近一次使用的分类 */
  history: ReadonlyMap<string, { kind: string; categoryId: string }>
}

function categoryFor(row: BillImportRow, ctx: ImportContext, catalog: ReturnType<typeof buildCategoryCatalog>): string | null {
  const remembered = ctx.history.get(row.counterparty)
  if (remembered && remembered.kind === row.kind && catalog.some((c) => c.id === remembered.categoryId)) {
    return remembered.categoryId
  }
  const text = `${row.hint} ${row.counterparty} ${row.item}`
  const rules = row.kind === 'expense' ? HINT_RULES : INCOME_RULES
  for (const rule of rules) {
    if (!rule.re.test(text)) continue
    const hit = catalog.find((c) => c.kind === row.kind && c.seedKey === rule.seedKey)
    if (hit) return hit.id
  }
  return resolveCategory(row.kind, row.hint || null, catalog)?.id ?? null
}

function platformAccount(source: BillSource, accounts: readonly OcrAccountOption[]): OcrAccountOption | null {
  return source === 'wechat'
    ? accounts.find((a) => a.seedKey === 'account.wechat') ?? accounts.find((a) => a.name.includes('微信')) ?? null
    : accounts.find((a) => a.seedKey === 'account.alipay') ?? accounts.find((a) => a.name.includes('支付宝')) ?? null
}

export function buildImportRows(rows: readonly BillImportRow[], ctx: ImportContext): NewTransaction[] {
  const catalog = buildCategoryCatalog(ctx.categories)
  const fallbackAccount = platformAccount(ctx.source, ctx.accounts)
  return rows.map((row) => ({
    id: importTransactionId(ctx.source, row.externalId),
    kind: row.kind,
    amountCents: row.amountCents,
    occurredOn: row.occurredOn,
    note: importNote(row),
    categoryId: categoryFor(row, ctx, catalog),
    accountId: (matchAccountByPaymentChannel(row.method, ctx.accounts) ?? fallbackAccount)?.id ?? null,
    toAccountId: null,
  }))
}

/** 已有非导入记录按 (类型, 金额, 日期) 计数，每笔只抵消一条导入记录。 */
export function dropDuplicates(
  rows: NewTransaction[],
  existing: ReadonlyArray<{ id: string; kind: string; amountCents: number; occurredOn: string }>,
): { rows: NewTransaction[]; duplicates: number } {
  const key = (kind: string, amount: number, date: string) => `${kind}|${amount}|${date}`
  const pool = new Map<string, number>()
  for (const row of existing) {
    if (isImportedId(row.id)) continue
    const k = key(row.kind, row.amountCents, row.occurredOn)
    pool.set(k, (pool.get(k) ?? 0) + 1)
  }
  const kept: NewTransaction[] = []
  let duplicates = 0
  for (const row of rows) {
    const k = key(row.kind, row.amountCents, row.occurredOn)
    const left = pool.get(k) ?? 0
    if (left > 0) {
      pool.set(k, left - 1)
      duplicates += 1
    } else {
      kept.push(row)
    }
  }
  return { rows: kept, duplicates }
}
