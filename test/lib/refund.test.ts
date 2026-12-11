import { describe, expect, test } from 'vitest'
import { NOTE_MAX, planRefund, refundNote } from '@/lib/refund'

describe('planRefund', () => {
  test('部分退款改为实付金额并在备注里注明', () => {
    expect(planRefund({ amountCents: 4990, note: '闲鱼 · 清灰' }, 1000)).toEqual({
      action: 'update', amountCents: 3990, note: '闲鱼 · 清灰 · 退款 10.00',
    })
    expect(planRefund({ amountCents: 4990, note: '' }, 990)).toEqual({
      action: 'update', amountCents: 4000, note: '退款 9.90',
    })
  })

  test('全额退款删除原支出', () => {
    expect(planRefund({ amountCents: 4990, note: 'x' }, 4990)).toEqual({ action: 'delete' })
  })

  test('超额或非正数退款被拒绝', () => {
    expect(() => planRefund({ amountCents: 100, note: '' }, 101)).toThrow(RangeError)
    expect(() => planRefund({ amountCents: 100, note: '' }, 0)).toThrow(RangeError)
    expect(() => planRefund({ amountCents: 100, note: '' }, 1.5)).toThrow(RangeError)
  })

  test('长备注截断后仍保留退款标记且不超过输入框上限', () => {
    const note = refundNote('很'.repeat(80), 123456)
    expect(note.length).toBeLessThanOrEqual(NOTE_MAX)
    expect(note.endsWith('退款 1,234.56')).toBe(true)
    expect(note).toContain('…')
  })
})
