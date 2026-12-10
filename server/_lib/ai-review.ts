/** AI 看账：只向模型提供月度汇总数字，不发送流水明细与备注。 */
import { z } from 'zod'
import type { AiReviewMood, AiReviewResponse, StatsResponse } from '../../shared/contracts.ts'
import { callAiJson, type AiChannelConfig } from './ai.ts'
import { ApiError, type ApiRequest } from './http.ts'
import { clientIp } from './rate-limit.ts'

const MIN_RECORDS = 3
const WINDOW_MS = 60_000
const MAX_PER_WINDOW = 5
const hits = new Map<string, number[]>()

/** 单实例内存限流，防止误触连续消耗额度。 */
export function assertReviewAllowed(req: ApiRequest, now = Date.now()): void {
  const key = clientIp(req)
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS)
  if (recent.length >= MAX_PER_WINDOW) {
    throw new ApiError(429, '生成太频繁，请稍后再试。', 'rate_limited')
  }
  recent.push(now)
  hits.set(key, recent)
}

const yuan = (cents: number) => Math.round(cents) / 100

/** 把统计结果压缩成模型可读的摘要对象。 */
export function buildReviewDigest(stats: StatsResponse) {
  const t = stats.totals
  return {
    month: stats.month,
    isCurrentMonth: stats.today.slice(0, 7) === stats.month,
    expense: yuan(t.expenseCents),
    income: yuan(t.incomeCents),
    balance: yuan(t.balanceCents),
    savingRate: t.incomeCents > 0 ? Number((t.balanceCents / t.incomeCents).toFixed(3)) : null,
    counts: stats.counts,
    averageDailyExpense: yuan(stats.averageDailyExpenseCents),
    largestExpense: yuan(stats.largestExpenseCents),
    smallExpenseUnder20: yuan(stats.smallExpenseCents),
    futureRecordCount: stats.futureRecordCount,
    topExpenseCategories: stats.expenseByCategory.slice(0, 8).map((c) => ({
      name: c.name ?? '未分类',
      amount: yuan(c.amountCents),
      share: Number(c.share.toFixed(3)),
      count: c.count,
    })),
    comparison: stats.comparison
      ? {
          mode: stats.comparison.mode,
          previousExpense: yuan(stats.comparison.previous.expenseCents),
          previousIncome: yuan(stats.comparison.previous.incomeCents),
          expenseChanges: stats.comparison.expenseChanges.slice(0, 5).map((c) => ({
            name: c.name,
            current: yuan(c.currentCents),
            previous: yuan(c.previousCents),
          })),
        }
      : null,
    trend: stats.monthlyTrend.map((p) => ({ month: p.month, expense: yuan(p.expenseCents), income: yuan(p.incomeCents) })),
  }
}

const SYSTEM_PROMPT = `你是「拾贝记账」里一位温和、务实的记账伙伴，根据用户的月度汇总数据写一段点评。
规则：
1. 只依据给出的数字，不编造数据，不提及没有的分类。金额单位是元。
2. 语气友好、具体，避免说教；建议必须可执行。
3. 当月未结束（isCurrentMonth=true）时按「截至目前」表述。
4. 只输出一个 JSON 对象，不要任何额外文字：
{"headline":"不超过24字的一句话结论","summary":"两到三句整体点评","highlights":["最多3条现象"],"suggestions":["最多3条建议"],"mood":"great|steady|careful|alert"}
mood 含义：great 结余可观；steady 平稳；careful 需要留意；alert 明显超支或入不敷出。`

const clip = (max: number) => z.string().trim().min(1).transform((s) => s.slice(0, max))

const modelReviewSchema = z.object({
  headline: clip(24),
  summary: clip(200),
  highlights: z.array(clip(60)).default([]).transform((a) => a.slice(0, 3)),
  suggestions: z.array(clip(60)).default([]).transform((a) => a.slice(0, 3)),
  mood: z.enum(['great', 'steady', 'careful', 'alert']).catch('steady'),
})

function fallbackReview(stats: StatsResponse): AiReviewResponse {
  return {
    month: stats.month,
    headline: '账本还很新，先多记几笔吧',
    summary: '本月记录不足 3 笔，暂时看不出规律。坚持记一周，再来生成点评会更有参考价值。',
    highlights: [],
    suggestions: ['每天睡前花一分钟补记当天的花销'],
    mood: 'steady',
    generated: false,
    generatedAt: new Date().toISOString(),
    durationMs: 0,
  }
}

export async function generateReview(stats: StatsResponse, channel: AiChannelConfig): Promise<AiReviewResponse> {
  if (stats.totals.count < MIN_RECORDS) return fallbackReview(stats)

  const started = Date.now()
  const raw = await callAiJson({
    channel,
    temperature: 0.6,
    maxOutputTokens: 800,
    timeoutMs: 20_000,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify(buildReviewDigest(stats)) },
    ],
  })

  let parsed: z.infer<typeof modelReviewSchema>
  try {
    parsed = modelReviewSchema.parse(JSON.parse(raw))
  } catch {
    throw new ApiError(502, 'AI 返回的点评格式不正确，请重试。', 'ai_service_error')
  }

  return {
    month: stats.month,
    ...parsed,
    mood: parsed.mood as AiReviewMood,
    generated: true,
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
  }
}
