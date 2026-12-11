/** 服务端请求校验，金额使用整数分且上限与前端一致。 */
import { z } from 'zod'
import {
  ACCOUNT_KINDS,
  AI_PROTOCOLS,
  API_TOKEN_SCOPES,
  CATEGORY_KINDS,
  RECURRENCE_FREQUENCIES,
  TRANSACTION_KINDS,
} from '../../shared/domain.ts'
import { ApiError, queryParam } from './http.ts'

/** 金额上限（分）：与 src/lib/money.ts 的 9 位整数输入上限对齐 */
export const MAX_AMOUNT_CENTS = 99_999_999_999

const amountCents = z
  .number()
  .int('金额必须是整数分')
  .positive('金额必须大于 0')
  .max(MAX_AMOUNT_CENTS, '金额超出可记录范围')

const name = (max: number, label: string) =>
  z.string().trim().min(1, `${label}不能为空`).max(max, `${label}过长`)

const noteField = z.string().trim().max(500, '备注过长')

/** 标签：去空白后去重，最多 10 个，每个不超过 20 字。 */
const tagsField = z
  .array(z.string().trim().min(1, '标签不能为空').max(20, '标签过长'))
  .max(10, '标签最多 10 个')
  .transform((tags) => [...new Set(tags)])

const uuid = z.uuid('不是合法的 ID')

const dateKey = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期必须是 YYYY-MM-DD')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number) as [number, number, number]
    return m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate()
  }, '日期不存在')

const monthKey = z
  .string()
  .regex(/^\d{4}-\d{2}$/, '月份必须是 YYYY-MM')
  .refine((value) => {
    const m = Number.parseInt(value.slice(5, 7), 10)
    return m >= 1 && m <= 12
  }, '月份必须在 01–12 之间')

// 

/** 更新 schema 不复用带默认值的字段，防止缺失字段被默认值覆盖。 */
const accountName = name(40, '账户名')
const accountKind = z.enum(ACCOUNT_KINDS)
const accountIcon = name(40, '图标名')
/** 允许负数：信用卡欠款就是负余额 */
const accountInitialBalance = z
  .number()
  .int('余额必须是整数分')
  .min(-MAX_AMOUNT_CENTS, '余额超出可记录范围')
  .max(MAX_AMOUNT_CENTS, '余额超出可记录范围')
const accountIncludeInNetWorth = z.boolean()

export const accountCreateSchema = z.object({
  name: accountName,
  kind: accountKind,
  icon: accountIcon.default('Wallet'),
  initialBalanceCents: accountInitialBalance.default(0),
  includeInNetWorth: accountIncludeInNetWorth.default(true),
})

/** 更新：没有任何默认值，字段缺席即不改动 */
export const accountUpdateSchema = z.object({
  name: accountName.optional(),
  kind: accountKind.optional(),
  icon: accountIcon.optional(),
  initialBalanceCents: accountInitialBalance.optional(),
  includeInNetWorth: accountIncludeInNetWorth.optional(),
  sortOrder: z.number().int().min(0).max(100_000).optional(),
  archived: z.boolean().optional(),
})

// 

export const categoryCreateSchema = z.object({
  name: name(20, '分类名'),
  kind: z.enum(CATEGORY_KINDS),
  parentId: uuid.nullish(),
  icon: name(40, '图标名').nullish(),
  sortOrder: z.number().int().min(0).max(100_000).default(0),
})

export const categoryUpdateSchema = z.object({
  name: name(20, '分类名').optional(),
  icon: name(40, '图标名').nullish(),
  sortOrder: z.number().int().min(0).max(100_000).optional(),
  archived: z.boolean().optional(),
})

// 

/** 校验收支与转账形态，数据库 CHECK 约束提供最终保护。 */
export const transactionCreateSchema = z
  .object({
    id: uuid.optional(),
    kind: z.enum(TRANSACTION_KINDS),
    amountCents,
    occurredOn: dateKey,
    categoryId: uuid.nullish(),
    accountId: uuid.nullish(),
    toAccountId: uuid.nullish(),
    note: noteField.default(''),
    tags: tagsField.default([]),
  })
  .refine(
    (v) => v.kind === 'transfer' || v.toAccountId === null || v.toAccountId === undefined,
    { message: '只有转账才能指定转入账户', path: ['toAccountId'] },
  )
  .refine((v) => v.kind !== 'transfer' || (v.toAccountId && v.categoryId == null), {
    message: '转账不能有分类，且必须指定转入账户',
    path: ['toAccountId'],
  })
  .refine((v) => v.kind !== 'transfer' || (v.accountId && v.accountId !== v.toAccountId), {
    message: '转账的转出与转入账户必须是两个不同的账户',
    path: ['accountId'],
  })

export const ocrTransactionCreateSchema = z
  .object({
    id: uuid.optional(),
    ocrText: z.string().trim().max(20_000, 'OCR 文本过长').optional(),
    text: z.string().trim().max(20_000, 'OCR 文本过长').optional(),
    dryRun: z.boolean().default(false),
    /** 跳过疑似重复检查 */
    force: z.boolean().default(false),
    /** 账单列表截图，一次识别多笔 */
    multi: z.boolean().default(false),
    occurredOn: dateKey.optional(),
    accountId: uuid.optional(),
    defaultAccountId: uuid.optional(),
  })
  .transform((value) => ({
    id: value.id,
    ocrText: (value.ocrText && value.ocrText.length > 0 ? value.ocrText : value.text ?? '').trim(),
    dryRun: value.dryRun,
    force: value.force,
    multi: value.multi,
    occurredOn: value.occurredOn,
    accountId: value.accountId,
    defaultAccountId: value.defaultAccountId,
  }))
  .refine((value) => value.ocrText.length > 0, {
    message: 'ocrText 不能为空',
    path: ['ocrText'],
  })

/** 更新备注不设置默认值，未传入时保留原内容。 */
export const transactionUpdateSchema = z.object({
  amountCents: amountCents.optional(),
  occurredOn: dateKey.optional(),
  categoryId: uuid.nullish(),
  accountId: uuid.nullish(),
  toAccountId: uuid.nullish(),
  note: noteField.optional(),
  tags: tagsField.optional(),
})

/** 浏览器 PushSubscription.toJSON() 的结构 */
export const pushSubscribeSchema = z.object({
  endpoint: z.url('推送地址无效').max(2000),
  keys: z.object({
    p256dh: z.string().min(1).max(200),
    auth: z.string().min(1).max(100),
  }),
})

export const pushUnsubscribeSchema = z.object({
  endpoint: z.url('推送地址无效').max(2000),
})

export const transactionQuerySchema = z
  .object({
    month: monthKey.optional(),
    from: dateKey.optional(),
    to: dateKey.optional(),
    categoryId: uuid.optional(),
    accountId: uuid.optional(),
    q: z.string().trim().max(60, '关键词过长').optional(),
    kind: z.enum(TRANSACTION_KINDS).optional(),
    minCents: z.coerce.number().int().min(0).max(MAX_AMOUNT_CENTS).optional(),
    maxCents: z.coerce.number().int().min(0).max(MAX_AMOUNT_CENTS).optional(),
    limit: z.coerce.number().int().min(1).max(1000).default(500),
  })
  .refine((v) => v.minCents === undefined || v.maxCents === undefined || v.minCents <= v.maxCents, {
    message: '最小金额不能大于最大金额',
    path: ['minCents'],
  })
  .refine((v) => v.month === undefined || (v.from === undefined && v.to === undefined), {
    message: 'month 与 from/to 只能选一种',
  })
  .refine((v) => (v.from === undefined) === (v.to === undefined), {
    message: 'from 与 to 必须成对出现',
  })

export const summaryQuerySchema = z.object({
  month: monthKey.optional(),
  recent: z.coerce.number().int().min(0).max(50).default(0),
})

// 
// 统计
// 

export const statsQuerySchema = z.object({
  month: monthKey.optional(),
  /** 趋势范围最多 12 个月，限制单次聚合的数据量。 */
  months: z.coerce.number().int().min(2).max(12).default(6),
})

// 
// 预算
// 

export const budgetUpsertSchema = z.object({
  month: monthKey,
  /** 不传或 null 就是总预算 */
  categoryId: uuid.nullish(),
  amountCents,
})

export const budgetQuerySchema = z.object({ month: monthKey.optional() })

// 
// 周期记账
// 

/** 流水与周期规则共享转账、分类及账户约束。 */
function applyTxnShapeRules<T extends z.ZodTypeAny>(schema: T): T {
  return schema
    .refine((v: any) => v.kind === 'transfer' || v.toAccountId == null, {
      message: '只有转账才能指定转入账户',
      path: ['toAccountId'],
    })
    .refine((v: any) => v.kind !== 'transfer' || (v.toAccountId != null && v.categoryId == null), {
      message: '转账不能有分类，且必须指定转入账户',
      path: ['toAccountId'],
    })
    .refine((v: any) => v.kind !== 'transfer' || (v.accountId != null && v.accountId !== v.toAccountId), {
      message: '转账的转出与转入账户必须是两个不同的账户',
      path: ['accountId'],
    }) as unknown as T
}

const frequency = z.enum(RECURRENCE_FREQUENCIES)
const dayOfMonth = z.number().int().min(1).max(31)
const dayOfWeek = z.number().int().min(0).max(6)

/** 月度须指定几号，周度须指定星期，提前给出字段错误。 */
const scheduleRefine = [
  (v: { frequency?: string; dayOfMonth?: number | null }, ctx: z.RefinementCtx) => {
    if (v.frequency === 'monthly' && v.dayOfMonth == null) {
      ctx.addIssue({ code: 'custom', message: '每月重复需要选择几号', path: ['dayOfMonth'] })
    }
  },
  (v: { frequency?: string; dayOfWeek?: number | null }, ctx: z.RefinementCtx) => {
    if (v.frequency === 'weekly' && v.dayOfWeek == null) {
      ctx.addIssue({ code: 'custom', message: '每周重复需要选择星期几', path: ['dayOfWeek'] })
    }
  },
  (v: { startsOn?: string; endsOn?: string | null }, ctx: z.RefinementCtx) => {
    if (v.startsOn != null && v.endsOn != null && v.endsOn < v.startsOn) {
      ctx.addIssue({ code: 'custom', message: '结束日期不能早于开始日期', path: ['endsOn'] })
    }
  },
]

export const recurringCreateSchema = applyTxnShapeRules(
  z
    .object({
      kind: z.enum(TRANSACTION_KINDS),
      amountCents,
      categoryId: uuid.nullish(),
      accountId: uuid.nullish(),
      toAccountId: uuid.nullish(),
      note: noteField.default(''),
      frequency,
      intervalCount: z.number().int().min(1).max(365).default(1),
      dayOfMonth: dayOfMonth.nullish(),
      dayOfWeek: dayOfWeek.nullish(),
      startsOn: dateKey,
      endsOn: dateKey.nullish(),
    })
    .superRefine((v, ctx) => {
      for (const rule of scheduleRefine) rule(v, ctx)
    }),
)

/** 更新只校验请求可独立判定的字段，合并后的形态由数据库约束验证。 */
export const recurringUpdateSchema = z
  .object({
    amountCents: amountCents.optional(),
    categoryId: uuid.nullish(),
    accountId: uuid.nullish(),
    toAccountId: uuid.nullish(),
    note: noteField.optional(),
    frequency: frequency.optional(),
    intervalCount: z.number().int().min(1).max(365).optional(),
    dayOfMonth: dayOfMonth.nullish(),
    dayOfWeek: dayOfWeek.nullish(),
    startsOn: dateKey.optional(),
    endsOn: dateKey.nullish(),
    isActive: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    // 只查那一条无需知道库内状态就能判定的：起止顺序
    if (v.startsOn != null && v.endsOn != null && v.endsOn < v.startsOn) {
      ctx.addIssue({ code: 'custom', message: '结束日期不能早于开始日期', path: ['endsOn'] })
    }
  })

// 
// AI 渠道
// 

const aiProtocol = z.enum(AI_PROTOCOLS)

const aiBaseUrl = z
  .string()
  .trim()
  .min(1, 'Base URL 不能为空')
  .max(500, 'Base URL 过长')
  .refine((value) => {
    try {
      const parsed = new URL(value)
      return parsed.protocol === 'http:' || parsed.protocol === 'https:'
    } catch {
      return false
    }
  }, 'Base URL 必须是合法的 http(s) 地址')
  .transform((value) => value.replace(/\/+$/, ''))

const aiApiKey = z.string().trim().min(1, 'API Key 不能为空').max(500, 'API Key 过长')
const aiModel = name(120, '模型名')

export const aiChannelCreateSchema = z.object({
  name: name(40, '渠道名'),
  protocol: aiProtocol,
  baseUrl: aiBaseUrl,
  apiKey: aiApiKey,
  model: aiModel,
  isActive: z.boolean().optional(),
})

export const aiChannelUpdateSchema = z.object({
  name: name(40, '渠道名').optional(),
  protocol: aiProtocol.optional(),
  baseUrl: aiBaseUrl.optional(),
  apiKey: aiApiKey.optional(),
  model: aiModel.optional(),
  isActive: z.boolean().optional(),
})

export const aiChannelTestSchema = z
  .object({
    channelId: uuid.optional(),
    protocol: aiProtocol.optional(),
    baseUrl: aiBaseUrl.optional(),
    apiKey: aiApiKey.optional(),
    model: aiModel.optional(),
    ocrText: z.string().trim().min(1, '测试文本不能为空').max(20_000, '测试文本过长'),
  })
  .superRefine((value, ctx) => {
    if (value.channelId) return
    if (!value.protocol) ctx.addIssue({ code: 'custom', message: '请选择协议', path: ['protocol'] })
    if (!value.baseUrl) ctx.addIssue({ code: 'custom', message: 'Base URL 不能为空', path: ['baseUrl'] })
    if (!value.apiKey) ctx.addIssue({ code: 'custom', message: 'API Key 不能为空', path: ['apiKey'] })
    if (!value.model) ctx.addIssue({ code: 'custom', message: '模型名不能为空', path: ['model'] })
  })

export const aiReviewSchema = z.object({ month: monthKey.optional() })

//
// 外部访问令牌
//

export const apiTokenCreateSchema = z.object({
  name: name(40, '令牌名'),
  scope: z.enum(API_TOKEN_SCOPES),
})

//
// 账单导入
//

export const BILL_IMPORT_BATCH_SIZE = 500

const billText = (max: number) => z.string().trim().max(max).default('')

export const billImportSchema = z.object({
  source: z.enum(['wechat', 'alipay']),
  rows: z.array(z.object({
    externalId: z.string().trim().min(1).max(200),
    kind: z.enum(['expense', 'income']),
    amountCents,
    occurredOn: dateKey,
    counterparty: billText(100),
    item: billText(200),
    method: billText(100),
    hint: billText(50),
  })).min(1).max(BILL_IMPORT_BATCH_SIZE),
})

//
// 备份恢复
//

/** 备份里的 bigint 可能是字符串，统一转成安全整数。 */
const backupInt = z
  .union([z.number(), z.string().regex(/^-?\d+$/)])
  .transform(Number)
  .pipe(z.number().int().min(-MAX_AMOUNT_CENTS).max(MAX_AMOUNT_CENTS))

const backupDate = z
  .union([dateKey, z.string().regex(/^\d{4}-\d{2}-\d{2}T/).transform((v) => v.slice(0, 10))])

const backupTimestamp = z.union([z.string(), z.null()]).optional()

export const restoreCatalogSchema = z.object({
  step: z.literal('catalog'),
  accounts: z.array(z.object({
    id: uuid,
    name: name(40, '账户名'),
    kind: z.enum(ACCOUNT_KINDS),
    icon: z.string().trim().min(1).max(40).catch('Wallet'),
    initial_balance_cents: backupInt.default(0),
    include_in_net_worth: z.boolean().default(true),
    sort_order: z.number().int().min(0).max(100_000).catch(0),
    archived_at: backupTimestamp,
  })).max(500),
  categories: z.array(z.object({
    id: uuid,
    name: name(20, '分类名'),
    kind: z.enum(CATEGORY_KINDS),
    parent_id: uuid.nullable().optional(),
    icon: z.string().trim().max(40).nullable().optional(),
    sort_order: z.number().int().min(0).max(100_000).catch(0),
    is_system: z.boolean().default(false),
    archived_at: backupTimestamp,
  })).max(2000),
  recurringRules: z.array(z.object({
    id: uuid,
    kind: z.enum(TRANSACTION_KINDS),
    amount_cents: backupInt.pipe(z.number().positive()),
    category_id: uuid.nullable().optional(),
    account_id: uuid.nullable().optional(),
    to_account_id: uuid.nullable().optional(),
    note: z.string().max(500).default(''),
    frequency: z.enum(RECURRENCE_FREQUENCIES),
    interval_count: z.number().int().min(1).max(365).default(1),
    day_of_month: z.number().int().min(1).max(31).nullable().optional(),
    day_of_week: z.number().int().min(0).max(6).nullable().optional(),
    starts_on: backupDate,
    ends_on: backupDate.nullable().optional(),
    last_generated_on: backupDate.nullable().optional(),
    is_active: z.boolean().default(true),
  })).max(500).default([]),
  budgets: z.array(z.object({
    period_month: backupDate,
    category_id: uuid.nullable().optional(),
    amount_cents: backupInt.pipe(z.number().positive()),
  })).max(5000).default([]),
})

export const RESTORE_BATCH_SIZE = 500

export const restoreTransactionsSchema = z.object({
  step: z.literal('transactions'),
  items: z.array(z.object({
    id: uuid,
    kind: z.enum(TRANSACTION_KINDS),
    amountCents: amountCents,
    occurredOn: dateKey,
    note: z.string().max(500).default(''),
    categoryId: uuid.nullable(),
    accountId: uuid.nullable(),
    toAccountId: uuid.nullable(),
    recurringRuleId: uuid.nullable().default(null),
  })).min(1).max(RESTORE_BATCH_SIZE),
})

export const restoreSchema = z.discriminatedUnion('step', [restoreCatalogSchema, restoreTransactionsSchema])

export type RestoreCatalogInput = z.infer<typeof restoreCatalogSchema>
export type RestoreTransactionsInput = z.infer<typeof restoreTransactionsSchema>

export const widgetQuerySchema = z.object({
  format: z.enum(['json', 'text']).default('json'),
})

//
// 导出
//

export const exportQuerySchema = z
  .object({
    format: z.enum(['json', 'csv']).default('json'),
    from: dateKey.optional(),
    to: dateKey.optional(),
  })
  // 拒绝反向日期范围，避免误导性的空导出。
  .refine((v) => v.from === undefined || v.to === undefined || v.from <= v.to, {
    message: '开始日期不能晚于结束日期',
    path: ['from'],
  })

export type AccountCreateInput = z.infer<typeof accountCreateSchema>
export type AccountUpdateInput = z.infer<typeof accountUpdateSchema>
export type CategoryCreateInput = z.infer<typeof categoryCreateSchema>
export type CategoryUpdateInput = z.infer<typeof categoryUpdateSchema>
export type TransactionCreateInput = z.infer<typeof transactionCreateSchema>
export type OcrTransactionCreateInput = z.infer<typeof ocrTransactionCreateSchema>
export type TransactionUpdateInput = z.infer<typeof transactionUpdateSchema>
export type TransactionQueryInput = z.infer<typeof transactionQuerySchema>
export type SummaryQueryInput = z.infer<typeof summaryQuerySchema>
export type StatsQueryInput = z.infer<typeof statsQuerySchema>
export type BudgetUpsertInput = z.infer<typeof budgetUpsertSchema>
export type BudgetQueryInput = z.infer<typeof budgetQuerySchema>
export type RecurringCreateInput = z.infer<typeof recurringCreateSchema>
export type RecurringUpdateInput = z.infer<typeof recurringUpdateSchema>
export type ExportQueryInput = z.infer<typeof exportQuerySchema>
export type AiChannelCreateInput = z.infer<typeof aiChannelCreateSchema>
export type AiChannelUpdateInput = z.infer<typeof aiChannelUpdateSchema>
export type AiChannelTestInput = z.infer<typeof aiChannelTestSchema>

/** 为了在导出与预算接口里复用 */
export { amountCents, dateKey, monthKey, uuid }
export { RECURRENCE_FREQUENCIES }

/** 优先读取路径参数，防止查询参数覆盖 ID。 */
export function pathId(req: {
  params?: Record<string, string | undefined>
  query?: Record<string, string | string[] | undefined>
}): string {
  const parsed = uuid.safeParse(queryParam(req, 'id'))
  if (!parsed.success) {
    throw new ApiError(400, '路径里的 ID 不是合法的 UUID', 'invalid_id')
  }
  return parsed.data
}
