/** 只读摘要接口：供快捷指令、Scriptable 等小组件脚本使用只读令牌读取本月概况。 */
import type { WidgetSummaryResponse } from '../shared/contracts.ts'
import { authenticateExternal } from './_lib/api-tokens.ts'
import { sql } from './_lib/db.ts'
import { toCents } from './_lib/money.ts'
import { monthRange, monthStart, todayInAppZone } from './_lib/period.ts'
import { json, parseQuery, route } from './_lib/route.ts'
import { widgetQuerySchema } from './_lib/validators.ts'

interface RawWidgetRow {
  expense_cents: string | number | null
  income_cents: string | number | null
  today_expense_cents: string | number | null
  budget_cents: string | number | null
}

function yuan(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const [whole, fraction] = (Math.abs(cents) / 100).toFixed(2).split('.') as [string, string]
  return `${sign}¥${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction}`
}

export function widgetText(summary: Omit<WidgetSummaryResponse, 'text'>): string {
  const parts = [`本月支出 ${yuan(summary.expenseCents)}`, `今日 ${yuan(summary.todayExpenseCents)}`]
  if (summary.budgetRemainingCents !== null) {
    parts.push(
      summary.budgetRemainingCents >= 0
        ? `预算剩 ${yuan(summary.budgetRemainingCents)}`
        : `预算超 ${yuan(-summary.budgetRemainingCents)}`,
    )
  }
  return parts.join(' · ')
}

export default route(
  {
    GET: async (req, res) => {
      await authenticateExternal(req, res, { scope: 'read', allowSession: true })
      const query = parseQuery(req, widgetQuerySchema)

      const today = todayInAppZone()
      const month = today.slice(0, 7)
      const { from, to } = monthRange(month)

      const [row] = (await sql()`
        select
          coalesce(sum(case when kind = 'expense' then amount_cents else 0 end), 0) as expense_cents,
          coalesce(sum(case when kind = 'income' then amount_cents else 0 end), 0) as income_cents,
          coalesce(sum(case when kind = 'expense' and occurred_on = ${today} then amount_cents else 0 end), 0)
            as today_expense_cents,
          (select amount_cents from budgets where period_month = ${monthStart(month)} and category_id is null)
            as budget_cents
        from transactions
        where occurred_on >= ${from} and occurred_on <= ${to}
      `) as unknown as RawWidgetRow[]

      const expenseCents = toCents(row?.expense_cents)
      const budgetCents = row?.budget_cents == null ? null : toCents(row.budget_cents)
      const base = {
        month,
        today,
        expenseCents,
        incomeCents: toCents(row?.income_cents),
        todayExpenseCents: toCents(row?.today_expense_cents),
        budgetCents,
        budgetRemainingCents: budgetCents === null ? null : budgetCents - expenseCents,
      }
      const payload: WidgetSummaryResponse = { ...base, text: widgetText(base) }

      if (query.format === 'text') {
        const body = payload.text
        res.statusCode = 200
        res.setHeader('content-type', 'text/plain; charset=utf-8')
        res.setHeader('cache-control', 'no-store, max-age=0')
        res.setHeader('content-length', Buffer.byteLength(body))
        res.end(body)
        return
      }

      json(res, 200, payload)
    },
  },
  { auth: false },
)
