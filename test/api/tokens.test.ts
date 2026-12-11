// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ApiRequest, ApiResponse, Handler } from '../../server/_lib/http.ts'
import {
  authenticateExternal,
  generateTokenSecret,
  hashToken,
  isTokenSecret,
  tokenPrefixOf,
} from '../../server/_lib/api-tokens.ts'
import listHandler from '../../server/tokens/index.ts'
import itemHandler from '../../server/tokens/[id].ts'
import widgetHandler, { widgetText } from '../../server/widget.ts'
import { resolveApiRoute } from '../../server/router.ts'

const { mockSelect, mockInsert, mockUpdate, mockDelete, mockSql, mockReadSession, mockRequireSession } =
  vi.hoisted(() => ({
    mockSelect: vi.fn(),
    mockInsert: vi.fn(),
    mockUpdate: vi.fn(),
    mockDelete: vi.fn(),
    mockSql: vi.fn(),
    mockReadSession: vi.fn(),
    mockRequireSession: vi.fn(),
  }))

vi.mock('../../server/_lib/db.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../server/_lib/db.ts')>(),
  db: () => ({ select: mockSelect, insert: mockInsert, update: mockUpdate, delete: mockDelete }),
  sql: () => mockSql,
}))

vi.mock('../../server/_lib/auth.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../server/_lib/auth.ts')>(),
  readSession: mockReadSession,
  requireSession: mockRequireSession,
}))

const ACCESS_KEY = 'token-test-access-key-0001'
const TOKEN_ID = '33333333-3333-4333-8333-333333333333'

function selectReturning(rows: unknown[]) {
  mockSelect.mockReturnValueOnce({
    from: () => ({
      where: () => ({ limit: async () => rows }),
      orderBy: async () => rows,
    }),
  })
}

function stubUpdate() {
  const set = vi.fn(() => ({ where: async () => [] }))
  mockUpdate.mockReturnValue({ set })
  return set
}

function tokenRow(secret: string, scope: 'ocr' | 'read') {
  return {
    id: TOKEN_ID,
    name: '快捷指令',
    scope,
    tokenHash: hashToken(secret),
    tokenPrefix: tokenPrefixOf(secret),
    lastUsedAt: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
  }
}

function fakeReq(options: { method?: string; headers?: Record<string, string>; body?: unknown; query?: Record<string, string>; params?: Record<string, string>; ip?: string }) {
  return {
    method: options.method ?? 'GET',
    headers: options.headers ?? {},
    body: options.body,
    query: options.query ?? {},
    params: options.params ?? {},
    socket: { remoteAddress: options.ip ?? '127.0.0.20' },
  } as unknown as ApiRequest
}

async function call(handler: Handler, options: Parameters<typeof fakeReq>[0]) {
  let text = ''
  const headers: Record<string, string> = {}
  const res = {
    statusCode: 0,
    headersSent: false,
    writableEnded: false,
    setHeader: (name: string, value: unknown) => { headers[name.toLowerCase()] = String(value) },
    end: (chunk: string) => { text = chunk },
  } as unknown as ApiResponse
  await handler(fakeReq(options), res)
  const isJson = headers['content-type']?.includes('json')
  return { status: res.statusCode, body: isJson ? JSON.parse(text) : text, headers }
}

const res = {} as ApiResponse

beforeEach(() => {
  vi.stubEnv('APP_ACCESS_KEY', ACCESS_KEY)
  vi.stubEnv('APP_TIME_ZONE', 'Asia/Shanghai')
  mockSelect.mockReset()
  mockInsert.mockReset()
  mockUpdate.mockReset()
  mockDelete.mockReset()
  mockSql.mockReset()
  mockReadSession.mockReset().mockResolvedValue(null)
  mockRequireSession.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('令牌生成', () => {
  test('明文带前缀、足够随机，摘要稳定且不等于明文', () => {
    const a = generateTokenSecret()
    const b = generateTokenSecret()
    expect(isTokenSecret(a)).toBe(true)
    expect(a).not.toBe(b)
    expect(a.length).toBeGreaterThanOrEqual(40)
    expect(hashToken(a)).toBe(hashToken(a))
    expect(hashToken(a)).not.toContain(a)
    expect(tokenPrefixOf(a)).toBe(a.slice(0, 8))
  })
})

describe('authenticateExternal', () => {
  test('权限匹配的令牌通过并记录使用时间', async () => {
    const secret = generateTokenSecret()
    selectReturning([tokenRow(secret, 'ocr')])
    const set = stubUpdate()
    const result = await authenticateExternal(
      fakeReq({ headers: { authorization: `Bearer ${secret}` }, ip: '10.1.0.1' }),
      res,
      { scope: 'ocr' },
    )
    expect(result).toBe('token')
    expect(set).toHaveBeenCalledWith({ lastUsedAt: expect.any(Date) })
  })

  test('只读令牌不能用于自动记账', async () => {
    const secret = generateTokenSecret()
    selectReturning([tokenRow(secret, 'read')])
    await expect(authenticateExternal(
      fakeReq({ headers: { 'x-api-key': secret }, ip: '10.1.0.2' }),
      res,
      { scope: 'ocr', allowAccessKey: true },
    )).rejects.toMatchObject({ status: 401, code: 'unauthorized' })
  })

  test('不存在的令牌被拒绝', async () => {
    selectReturning([])
    await expect(authenticateExternal(
      fakeReq({ headers: { authorization: `Bearer ${generateTokenSecret()}` }, ip: '10.1.0.3' }),
      res,
      { scope: 'read' },
    )).rejects.toMatchObject({ status: 401 })
  })

  test('访问密钥只在显式允许时可用', async () => {
    await expect(authenticateExternal(
      fakeReq({ headers: { authorization: `Bearer ${ACCESS_KEY}` }, ip: '10.1.0.4' }),
      res,
      { scope: 'ocr', allowAccessKey: true },
    )).resolves.toBe('access_key')

    await expect(authenticateExternal(
      fakeReq({ headers: { authorization: `Bearer ${ACCESS_KEY}` }, ip: '10.1.0.5' }),
      res,
      { scope: 'read' },
    )).rejects.toMatchObject({ status: 401 })
  })

  test('无凭据时按配置回退到会话', async () => {
    mockReadSession.mockResolvedValueOnce({ expiresAt: Date.now() + 1000 })
    await expect(authenticateExternal(fakeReq({ ip: '10.1.0.6' }), res, { scope: 'read', allowSession: true }))
      .resolves.toBe('session')
    await expect(authenticateExternal(fakeReq({ ip: '10.1.0.7' }), res, { scope: 'read' }))
      .rejects.toMatchObject({ status: 401 })
  })
})

describe('令牌管理接口', () => {
  test('路由已注册', () => {
    expect(resolveApiRoute('/api/tokens')?.handler).toBe(listHandler)
    expect(resolveApiRoute(`/api/tokens/${TOKEN_ID}`)?.handler).toBe(itemHandler)
    expect(resolveApiRoute('/api/widget?format=text')?.handler).toBe(widgetHandler)
  })

  test('创建时只返回一次明文，数据库只写摘要', async () => {
    let inserted: Record<string, unknown> = {}
    mockInsert.mockReturnValueOnce({
      values: (values: Record<string, unknown>) => {
        inserted = values
        return { returning: async () => [{ ...values, id: TOKEN_ID, lastUsedAt: null, createdAt: new Date() }] }
      },
    })
    const response = await call(listHandler, { method: 'POST', body: { name: 'iPhone', scope: 'ocr' } })
    expect(response.status).toBe(201)
    expect(isTokenSecret(response.body.secret)).toBe(true)
    expect(inserted.tokenHash).toBe(hashToken(response.body.secret))
    expect(JSON.stringify(inserted)).not.toContain(response.body.secret)
    expect(response.body.token).not.toHaveProperty('tokenHash')
    expect(mockRequireSession).toHaveBeenCalled()
  })

  test('非法权限被拒绝', async () => {
    const response = await call(listHandler, { method: 'POST', body: { name: 'x', scope: 'admin' } })
    expect(response.status).toBe(400)
    expect(mockInsert).not.toHaveBeenCalled()
  })

  test('吊销不存在的令牌返回 404', async () => {
    mockDelete.mockReturnValueOnce({ where: () => ({ returning: async () => [] }) })
    const response = await call(itemHandler, { method: 'DELETE', params: { id: TOKEN_ID } })
    expect(response.status).toBe(404)
    expect(response.body.code).toBe('api_token_not_found')
  })
})

describe('只读摘要接口', () => {
  test('摘要文本包含本月、今日与预算剩余', () => {
    expect(widgetText({
      month: '2026-12', today: '2026-12-05', expenseCents: 123456, incomeCents: 0,
      todayExpenseCents: 2800, budgetCents: 200000, budgetRemainingCents: 76544,
    })).toBe('本月支出 ¥1,234.56 · 今日 ¥28.00 · 预算剩 ¥765.44')
    expect(widgetText({
      month: '2026-12', today: '2026-12-05', expenseCents: 300000, incomeCents: 0,
      todayExpenseCents: 0, budgetCents: 200000, budgetRemainingCents: -100000,
    })).toBe('本月支出 ¥3,000.00 · 今日 ¥0.00 · 预算超 ¥1,000.00')
  })

  test('只读令牌可取纯文本摘要，自动记账令牌被拒绝', async () => {
    const secret = generateTokenSecret()
    selectReturning([tokenRow(secret, 'read')])
    stubUpdate()
    mockSql.mockResolvedValueOnce([{ expense_cents: '5000', income_cents: '0', today_expense_cents: '1200', budget_cents: null }])
    const ok = await call(widgetHandler, {
      headers: { authorization: `Bearer ${secret}` }, query: { format: 'text' }, ip: '10.2.0.1',
    })
    expect(ok.status).toBe(200)
    expect(ok.headers['content-type']).toContain('text/plain')
    expect(ok.body).toBe('本月支出 ¥50.00 · 今日 ¥12.00')

    const ocrSecret = generateTokenSecret()
    selectReturning([tokenRow(ocrSecret, 'ocr')])
    const denied = await call(widgetHandler, {
      headers: { authorization: `Bearer ${ocrSecret}` }, ip: '10.2.0.2',
    })
    expect(denied.status).toBe(401)
  })
})
