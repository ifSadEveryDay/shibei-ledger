/** 分享小票：Canvas 2D 手绘月度账单，不含备注与账户名，可隐藏金额只显示占比。 */
import type { StatsResponse } from '@shared/contracts'
import { barsFor } from '@/lib/barcode'
import { formatYuan, formatYuanWithSymbol } from '@/lib/money'
import { monthPeriodLabel, receiptCode } from '@/lib/date'

export interface ShareReceiptOptions {
  stats: StatsResponse
  /** AI 点评的一句话结论，没有则不画 */
  headline?: string | null
  /** 消费指数人格印章，没有则不画 */
  persona?: string | null
  hideAmounts?: boolean
  /** 推广语与地址 */
  slogan?: string
  link?: string
}

const W = 390
const SCALE = 3
const PAD = 28
const TOOTH_W = 10
const TOOTH_H = 5
const MARGIN = 24
const PAPER = '#fcfaf6'
const COUNTER = '#e8e8e8'
const INK = '#0a0a0a'
const INK_SOFT = '#4a4a4a'
const INK_FAINT = '#6b6b6b'
const PERF = '#ababab'
const FONT = "'Shibei Dot', 'IBM Plex Mono', ui-monospace, monospace"

const font = (size: number) => `${size}px ${FONT}`

async function ensureFonts(): Promise<void> {
  if (!('fonts' in document)) return
  try {
    await Promise.all([
      document.fonts.load(font(14), '拾贝记账0123456789¥'),
      document.fonts.load(`14px 'IBM Plex Mono'`, '0123456789'),
    ])
  } catch {
    // 字体加载失败时使用回退字体
  }
}

type Op = (ctx: CanvasRenderingContext2D, y: number) => void

/** 先排版得到总高度，再一次性绘制。 */
class Layout {
  ops: { y: number; draw: Op }[] = []
  y = TOOTH_H + 26
  add(height: number, draw: Op): void {
    const y = this.y
    this.ops.push({ y, draw })
    this.y += height
  }
  gap(h: number): void {
    this.y += h
  }
}

function text(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, color = INK, align: CanvasTextAlign = 'left'): void {
  ctx.font = font(size)
  ctx.fillStyle = color
  ctx.textAlign = align
  ctx.textBaseline = 'top'
  ctx.fillText(s, x, y)
}

function perf(ctx: CanvasRenderingContext2D, y: number): void {
  ctx.strokeStyle = PERF
  ctx.lineWidth = 1
  ctx.setLineDash([4, 3])
  ctx.beginPath()
  ctx.moveTo(MARGIN + PAD, y + 0.5)
  ctx.lineTo(W - MARGIN - PAD, y + 0.5)
  ctx.stroke()
  ctx.setLineDash([])
}

/** 按字符宽度折行，中文无空格也能断开。 */
function wrap(ctx: CanvasRenderingContext2D, s: string, size: number, max: number): string[] {
  ctx.font = font(size)
  const lines: string[] = []
  let line = ''
  for (const ch of s) {
    if (ctx.measureText(line + ch).width > max && line) {
      lines.push(line)
      line = ch
    } else line += ch
  }
  if (line) lines.push(line)
  return lines.slice(0, 3)
}

function paperPath(ctx: CanvasRenderingContext2D, top: number, bottom: number): void {
  const left = MARGIN
  const right = W - MARGIN
  ctx.beginPath()
  ctx.moveTo(left, top + TOOTH_H)
  for (let x = left; x < right; x += TOOTH_W) {
    ctx.lineTo(Math.min(x + TOOTH_W / 2, right), top)
    ctx.lineTo(Math.min(x + TOOTH_W, right), top + TOOTH_H)
  }
  ctx.lineTo(right, bottom - TOOTH_H)
  for (let x = right; x > left; x -= TOOTH_W) {
    ctx.lineTo(Math.max(x - TOOTH_W / 2, left), bottom)
    ctx.lineTo(Math.max(x - TOOTH_W, left), bottom - TOOTH_H)
  }
  ctx.closePath()
}

function pct(share: number): string {
  return `${(share * 100).toFixed(share >= 0.1 ? 0 : 1)}%`
}

export async function renderShareReceipt(options: ShareReceiptOptions): Promise<Blob> {
  const { stats, headline, persona, hideAmounts = false } = options
  const slogan = options.slogan ?? '用拾贝记账，把日子记成小票'
  const link = options.link ?? 'github.com/cyuanyuan520/shibei-ledger'
  await ensureFonts()

  const measure = document.createElement('canvas').getContext('2d')!
  const left = MARGIN + PAD
  const right = W - MARGIN - PAD
  const inner = right - left
  const t = stats.totals
  const money = (c: number) => (hideAmounts ? '***' : formatYuan(c))
  const code = receiptCode(stats.month)
  const L = new Layout()
  const top = 0

  L.add(26, (c, y) => text(c, '拾 贝 记 账', W / 2, y, 20, INK, 'center'))
  L.add(20, (c, y) => text(c, `${monthPeriodLabel(stats.month)} · 月度账单`, W / 2, y, 12, INK_SOFT, 'center'))
  L.add(18, (c, y) => text(c, `NO.${code}`, W / 2, y, 11, INK_FAINT, 'center'))
  if (persona) {
    L.add(40, (c, y) => {
      c.save()
      c.translate(W / 2, y + 18)
      c.rotate((-6 * Math.PI) / 180)
      c.font = font(13)
      const w = c.measureText(persona).width + 20
      c.strokeStyle = INK
      c.lineWidth = 2
      c.strokeRect(-w / 2, -12, w, 24)
      text(c, persona, 0, -7, 13, INK, 'center')
      c.restore()
    })
  }
  L.gap(8)
  L.add(14, perf)

  const totalRow = (label: string, value: string, size = 14) =>
    L.add(size + 12, (c, y) => {
      text(c, label, left, y, 13, INK_SOFT)
      text(c, value, right, y - (size - 13) / 2, size, INK, 'right')
    })
  totalRow('支出', money(t.expenseCents), 22)
  totalRow('收入', money(t.incomeCents))
  totalRow('结余', hideAmounts
    ? (t.incomeCents > 0 ? `结余率 ${pct(t.balanceCents / t.incomeCents)}` : '—')
    : formatYuanWithSymbol(t.balanceCents))
  totalRow('笔数', `${t.count} 笔`)
  L.gap(4)
  L.add(14, perf)

  const cats = stats.expenseByCategory.slice(0, 5)
  if (cats.length) {
    L.add(22, (c, y) => text(c, '支出构成', left, y, 12, INK_FAINT))
    for (const cat of cats) {
      L.add(34, (c, y) => {
        text(c, cat.name ?? '未分类', left, y, 13)
        text(c, hideAmounts ? pct(cat.share) : `${formatYuan(cat.amountCents)}  ${pct(cat.share)}`, right, y, 12, INK_SOFT, 'right')
        c.fillStyle = '#eae7e1'
        c.fillRect(left, y + 20, inner, 4)
        c.fillStyle = INK
        c.fillRect(left, y + 20, Math.max(2, inner * Math.min(1, cat.share)), 4)
      })
    }
    L.gap(4)
    L.add(14, perf)
  }

  if (headline) {
    const lines = wrap(measure, `“${headline}”`, 14, inner)
    L.add(22, (c, y) => text(c, 'AI 看账', left, y, 12, INK_FAINT))
    for (const line of lines) L.add(22, (c, y) => text(c, line, left, y, 14))
    L.gap(6)
    L.add(14, perf)
  }

  L.gap(6)
  L.add(48, (c, y) => {
    const bars = barsFor(code)
    const total = bars.reduce((s, b) => s + b + 2, -2)
    let x = W / 2 - total / 2
    c.fillStyle = INK
    for (const b of bars) {
      c.fillRect(x, y, b, 34)
      x += b + 2
    }
    text(c, code.split('').join(' '), W / 2, y + 38, 10, INK_FAINT, 'center')
  })
  L.gap(8)
  L.add(20, (c, y) => text(c, '*** 本月已结账 ***', W / 2, y, 13, INK, 'center'))
  L.add(18, (c, y) => text(c, slogan, W / 2, y, 11, INK_SOFT, 'center'))
  L.add(16, (c, y) => text(c, link, W / 2, y, 10, INK_FAINT, 'center'))

  const paperBottom = L.y + 22 + TOOTH_H
  const H = paperBottom + MARGIN * 2
  const canvas = document.createElement('canvas')
  canvas.width = W * SCALE
  canvas.height = H * SCALE
  const ctx = canvas.getContext('2d')!
  ctx.scale(SCALE, SCALE)

  ctx.fillStyle = COUNTER
  ctx.fillRect(0, 0, W, H)
  ctx.translate(0, MARGIN)

  // 投影只画在纸上，文字不加阴影
  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,0.12)'
  ctx.shadowBlur = 12
  ctx.shadowOffsetY = 4
  paperPath(ctx, top, paperBottom)
  ctx.fillStyle = PAPER
  ctx.fill()
  ctx.restore()

  // 轻微纸纹：固定种子的细点，避免每次生成不同
  let seed = 7
  ctx.fillStyle = 'rgba(120,100,70,0.05)'
  for (let i = 0; i < 900; i++) {
    seed = (seed * 16807) % 2147483647
    const x = MARGIN + (seed % 1000) / 1000 * (W - MARGIN * 2)
    seed = (seed * 16807) % 2147483647
    const y = TOOTH_H + (seed % 1000) / 1000 * (paperBottom - TOOTH_H * 2)
    ctx.fillRect(x, y, 1, 1)
  }

  for (const op of L.ops) op.draw(ctx, op.y)

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('图片生成失败'))), 'image/png')
  })
}
