// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { ApiError, type ApiRequest, type ApiResponse } from '../../server/_lib/http.ts'
import { accounts, budgets, categories, recurringRules, transactions } from '../../db/schema.ts'
import handler from '../../server/restore.ts'
import { resolveApiRoute } from '../../server/router.ts'

const { mockSelect, mockInsert, mockUpdate, mockBatch, mockSql, mockRequireSession } = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockInsert: vi.fn(),
  mockUpdate: vi.fn(),
  mockBatch: vi.fn(),
  mockSql: vi.fn(),
  mockRequireSession: vi.fn(),
}))

vi.mock('../../server/_lib/db.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../server/_lib/db.ts')>(),
  db: () => ({ select: mockSelect, insert: mockInsert, update: mockUpdate, batch: mockBatch }),
  sql: () => mockSql,
}))

vi.mock('../../server/_lib/auth.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../server/_lib/auth.ts')>(),
  requireSession: mockRequireSession,
}))

const A1 = '00000000-0000-4000-8000-000000000001'
const C1 = '00000000-0000-4000-8000-000000000011'
const C2 = '00000000-0000-4000-8000-000000000012'
const T1 = '00000000-0000-4000-8000-000000000031'
const T2 = '00000000-0000-4000-8000-000000000032'

async function call(body: unknown) {
  let text = ''
  const req = { method: 'POST', headers: {}, body, query: {}, params: {}, socket: {} } as unknown as ApiRequest
  const res = {
    statusCode: 0, headersSent: false, writableEnded: false,
    setHeader: () => {}, end: (chunk: string) => { text = chunk },
  } as unknown as ApiResponse
  await handler(req, res)
  return { status: res.statusCode, body: JSON.parse(text) }
}

/** select().from(table) 或 select().from(table).where(...) 都返回对应行 */
function selectByTable(rows: Map<unknown, unknown[]>) {
  mockSelect.mockImplementation(() => ({
    from: (table: unknown) => {
      const result = rows.get(table) ?? []
      const promise = Promise.resolve(result) as Promise<unknown[]> & { where: () => Promise<unknown[]> }
      promise.where = () => Promise.resolve(result)
      return promise
    },
  }))
}

beforeEach(() => {
  for (const mock of [mockSelect, mockInsert, mockUpdate, mockBatch, mockSql, mockRequireSession]) mock.mockReset()
  mockRequireSession.mockResolvedValue(undefined)
})

describe('POST /api/restore', () => {
  test('路由已注册且要求登录', async () => {
    expect(resolveApiRoute('/api/restore')?.handler).toBe(handler)
    mockRequireSession.mockRejectedValueOnce(new ApiError(401, '需要先输入访问密钥', 'unauthorized'))
    expect((await call({ step: 'catalog', accounts: [], categories: [] })).status).toBe(401)
    expect(mockBatch).not.toHaveBeenCalled()
  })

  test('目录恢复在一次批量请求里按账户、一级、二级分类顺序写入', async () => {
    mockSql.mockResolvedValueOnce([])
    selectByTable(new Map())
    const inserted: unknown[] = []
    mockInsert.mockImplementation((table: unknown) => ({
      values: (values: unknown) => {
        const statement = { table, values }
        inserted.push(statement)
        return statement
      },
    }))
    mockBatch.mockResolvedValueOnce([])

    const response = await call({
      step: 'catalog',
      accounts: [{ id: A1, name: '现金', kind: 'cash', icon: 'Banknote', initial_balance_cents: '0', include_in_net_worth: true, sort_order: 0, archived_at: null }],
      categories: [
        { id: C2, name: '午餐', kind: 'expense', parent_id: C1, icon: null, sort_order: 0, is_system: true, archived_at: null },
        { id: C1, name: '餐饮', kind: 'expense', parent_id: null, icon: 'Utensils', sort_order: 0, is_system: true, archived_at: null },
      ],
      recurringRules: [],
      budgets: [{ period_month: '2026-11-01', category_id: null, amount_cents: '300000' }],
    })

    expect(response.status).toBe(200)
    expect(response.body.created).toEqual({ accounts: 1, categories: 2, rules: 0, budgets: 1 })
    expect(mockBatch).toHaveBeenCalledTimes(1)
    const tables = (mockBatch.mock.calls[0]![0] as Array<{ table: unknown }>).map((statement) => statement.table)
    expect(tables).toEqual([accounts, categories, categories, budgets])
    const [, roots, children] = mockBatch.mock.calls[0]![0] as Array<{ values: Array<{ id: string }> }>
    expect(roots!.values.map((row) => row.id)).toEqual([C1])
    expect(children!.values.map((row) => row.id)).toEqual([C2])
    expect(tables).not.toContain(recurringRules)
  })

  test('流水批次按冲突跳过，并报告写入与跳过数量', async () => {
    selectByTable(new Map<unknown, unknown[]>([
      [categories, [{ id: C2, kind: 'expense' }]],
      [accounts, [{ id: A1 }]],
    ]))
    const conflict = vi.fn(() => ({ returning: async () => [{ id: T1 }] }))
    mockInsert.mockImplementation((table: unknown) => {
      expect(table).toBe(transactions)
      return { values: () => ({ onConflictDoNothing: conflict }) }
    })

    const response = await call({
      step: 'transactions',
      items: [
        { id: T1, kind: 'expense', amountCents: 100, occurredOn: '2026-11-02', note: '', categoryId: C2, accountId: A1, toAccountId: null, recurringRuleId: null },
        { id: T2, kind: 'expense', amountCents: 100, occurredOn: '2026-11-02', note: '', categoryId: C2, accountId: A1, toAccountId: null, recurringRuleId: null },
      ],
    })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ inserted: 1, skipped: 1 })
    expect(conflict).toHaveBeenCalledWith()
  })

  test('批次超过 500 笔或步骤未知时返回 400', async () => {
    const item = { id: T1, kind: 'expense', amountCents: 1, occurredOn: '2026-11-02', note: '', categoryId: null, accountId: null, toAccountId: null }
    expect((await call({ step: 'transactions', items: Array.from({ length: 501 }, () => item) })).status).toBe(400)
    expect((await call({ step: 'wipe' })).status).toBe(400)
    expect(mockInsert).not.toHaveBeenCalled()
  })
})
