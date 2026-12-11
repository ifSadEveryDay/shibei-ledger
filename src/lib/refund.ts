/**
 * 退款冲抵原支出：部分退款把原支出改为实付金额并在备注里记下退款，全额退款删除原支出。
 *
 * 退款按原路退回，账户余额与直接少付一样；统计、预算与离线缓存都沿用原有口径，无需另算。
 */
import { formatYuan } from './money'

/** 与记账面板备注输入框的长度一致 */
export const NOTE_MAX = 60

export type RefundPlan =
  | { action: 'delete' }
  | { action: 'update'; amountCents: number; note: string }

export function refundNote(note: string, refundCents: number): string {
  const tag = `退款 ${formatYuan(refundCents)}`
  const base = note.trim()
  if (base === '') return tag
  const room = NOTE_MAX - tag.length - 3
  const kept = base.length > room ? `${base.slice(0, Math.max(0, room - 1))}…` : base
  return `${kept} · ${tag}`
}

export function planRefund(original: { amountCents: number; note: string }, refundCents: number): RefundPlan {
  if (!Number.isInteger(refundCents) || refundCents <= 0) throw new RangeError('退款金额必须大于 0')
  if (refundCents > original.amountCents) throw new RangeError('退款金额不能超过原支出')
  if (refundCents === original.amountCents) return { action: 'delete' }
  return {
    action: 'update',
    amountCents: original.amountCents - refundCents,
    note: refundNote(original.note, refundCents),
  }
}
