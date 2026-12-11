/**
 * 解析微信支付与支付宝导出的账单文件（CSV 或 XLSX），在浏览器本地完成，原始文件不上传。
 *
 * 两个平台的表头前都有若干行说明文字，这里按「同时含有交易时间与金额的那一行」定位表头，
 * 再按列名取值，列的顺序变化不影响解析。
 */
import type { BillImportRow, BillSource } from '@shared/contracts'

export interface ParsedBillFile {
  source: BillSource
  rows: BillImportRow[]
  /** 收/支为「/」或「不计收支」的记录，如提现、还款、理财转入 */
  neutral: number
  /** 交易关闭、失败或已全额退款的记录 */
  closed: number
  /** 金额或日期无法识别的记录 */
  invalid: number
  from: string | null
  to: string | null
}

export class BillFileError extends Error {}

// 文本解码

/** UTF-8 解码失败时回退 GB18030（支付宝 CSV 默认 GBK 编码）。 */
export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
  } catch {
    return new TextDecoder('gb18030').decode(bytes)
  }
}

// CSV

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]!
    if (quoted) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"' && cell.trim() === '') {
      cell = ''
      quoted = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[index + 1] === '\n') index += 1
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

// XLSX（只读第一张工作表）

interface ZipEntry { name: string; method: number; offset: number; compressedSize: number }

function readZipEntries(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = -1
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 65_557); index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) {
      end = index
      break
    }
  }
  if (end < 0) throw new BillFileError('XLSX 文件已损坏。')

  const count = view.getUint16(end + 10, true)
  let cursor = view.getUint32(end + 16, true)
  const entries: ZipEntry[] = []
  const decoder = new TextDecoder()
  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new BillFileError('XLSX 文件已损坏。')
    const method = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const offset = view.getUint32(cursor + 42, true)
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength))
    entries.push({ name, method, offset, compressedSize })
    cursor += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

async function readZipFile(bytes: Uint8Array, entry: ZipEntry): Promise<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const nameLength = view.getUint16(entry.offset + 26, true)
  const extraLength = view.getUint16(entry.offset + 28, true)
  const start = entry.offset + 30 + nameLength + extraLength
  const data = bytes.slice(start, start + entry.compressedSize)
  if (entry.method === 0) return new TextDecoder().decode(data)
  if (entry.method !== 8) throw new BillFileError('XLSX 使用了不支持的压缩方式。')
  if (typeof DecompressionStream === 'undefined') {
    throw new BillFileError('当前浏览器无法读取 XLSX，请导出 CSV 后再试。')
  }
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Response(stream).text()
}

function xmlText(value: string): string {
  return value
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&amp;/g, '&')
}

function columnIndex(ref: string): number {
  let index = 0
  for (const ch of ref.replace(/\d+$/, '')) index = index * 26 + (ch.charCodeAt(0) - 64)
  return index - 1
}

/** Excel 日期序列号转 YYYY-MM-DD HH:mm:ss（1900 日期系统）。 */
function excelSerialToText(serial: number): string {
  const ms = Math.round((serial - 25569) * 86_400_000)
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19)
}

export async function parseXlsx(bytes: Uint8Array): Promise<string[][]> {
  const entries = readZipEntries(bytes)
  const find = (name: string) => entries.find((entry) => entry.name === name)
  const sheetEntry = find('xl/worksheets/sheet1.xml')
    ?? entries.find((entry) => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name))
  if (!sheetEntry) throw new BillFileError('XLSX 里没有工作表。')

  const sharedEntry = find('xl/sharedStrings.xml')
  const shared = sharedEntry
    ? [...(await readZipFile(bytes, sharedEntry)).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
        xmlText([...m[1]!.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')))
    : []

  const sheet = await readZipFile(bytes, sheetEntry)
  const rows: string[][] = []
  for (const rowMatch of sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = []
    for (const cellMatch of rowMatch[1]!.matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cellMatch[1] ?? ''
      const body = cellMatch[2] ?? ''
      const ref = /r="([A-Z]+\d+)"/.exec(attrs)?.[1]
      const type = /t="(\w+)"/.exec(attrs)?.[1]
      const style = /s="(\d+)"/.exec(attrs)?.[1]
      const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1]
      let value = ''
      if (type === 's' && raw !== undefined) value = shared[Number(raw)] ?? ''
      else if (type === 'inlineStr') value = xmlText(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '')
      else if (raw !== undefined) value = xmlText(raw)
      // 带样式的小数通常是日期序列号
      if (type === undefined && style !== undefined && /^\d{5}\.\d+$/.test(value)) value = excelSerialToText(Number(value))
      const index = ref ? columnIndex(ref) : row.length
      while (row.length < index) row.push('')
      row[index] = value
    }
    rows.push(row)
  }
  return rows
}

// 表格到账单记录

const COLUMNS = {
  time: ['交易时间', '交易创建时间', '付款时间'],
  direction: ['收/支'],
  amount: ['金额(元)', '金额（元）', '金额'],
  counterparty: ['交易对方'],
  item: ['商品', '商品说明', '商品名称'],
  method: ['支付方式', '收/付款方式'],
  status: ['当前状态', '交易状态'],
  hint: ['交易分类', '交易类型'],
  id: ['交易单号', '交易订单号', '交易号'],
} as const

type Column = keyof typeof COLUMNS

const CLOSED_RE = /关闭|失败|撤销|已全额退款|未支付|等待付款/
const PLACEHOLDER_RE = /^[/\-—\s]*$/

function clean(value: string | undefined): string {
  const text = (value ?? '').replace(/\s+/g, ' ').trim()
  return PLACEHOLDER_RE.test(text) ? '' : text
}

export function parseAmount(value: string): number | null {
  const text = value.replace(/[¥￥,\s]/g, '')
  const match = /^-?(\d+)(?:\.(\d{1,2}))?$/.exec(text)
  if (!match) return null
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return cents > 0 ? cents : null
}

export function parseBillDate(value: string): string | null {
  const match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(value.trim())
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function detectSource(table: string[][], header: string[]): BillSource {
  const preamble = table.slice(0, 30).flat().join('')
  if (/微信支付/.test(preamble)) return 'wechat'
  if (/支付宝/.test(preamble)) return 'alipay'
  return header.includes('交易分类') || header.includes('交易订单号') ? 'alipay' : 'wechat'
}

export function tableToBill(table: string[][]): ParsedBillFile {
  const headerIndex = table.findIndex((row) => {
    const cells = row.map((cell) => cell.trim())
    return COLUMNS.time.some((name) => cells.includes(name)) && COLUMNS.amount.some((name) => cells.includes(name))
  })
  if (headerIndex < 0) throw new BillFileError('没有找到账单表头，请确认是微信支付或支付宝导出的账单文件。')

  const header = table[headerIndex]!.map((cell) => cell.trim())
  const index = {} as Record<Column, number>
  for (const [key, names] of Object.entries(COLUMNS) as Array<[Column, readonly string[]]>) {
    index[key] = names.map((name) => header.indexOf(name)).find((at) => at >= 0) ?? -1
  }
  if (index.direction < 0) throw new BillFileError('账单缺少「收/支」列，无法区分支出与收入。')

  const source = detectSource(table.slice(0, headerIndex), header)
  const result: ParsedBillFile = { source, rows: [], neutral: 0, closed: 0, invalid: 0, from: null, to: null }
  const seen = new Map<string, number>()
  const get = (row: string[], key: Column) => (index[key] >= 0 ? clean(row[index[key]]) : '')

  for (const row of table.slice(headerIndex + 1)) {
    if (row.every((cell) => cell.trim() === '')) continue
    const time = get(row, 'time')
    // 列数多于表头说明某个单元格里的逗号拆开了这一行，取到的值不可信。
    if (time !== '' && row.slice(header.length).some((cell) => cell.trim() !== '')) {
      result.invalid += 1
      continue
    }
    // 支付宝表尾有统计说明行，没有日期的行直接忽略
    if (time === '' || /^-{3,}/.test(time)) continue

    const direction = get(row, 'direction')
    const kind = direction === '支出' ? 'expense' : direction === '收入' ? 'income' : null
    if (kind === null) {
      result.neutral += 1
      continue
    }
    if (CLOSED_RE.test(get(row, 'status'))) {
      result.closed += 1
      continue
    }
    const occurredOn = parseBillDate(time)
    const amountCents = parseAmount(get(row, 'amount'))
    if (occurredOn === null || amountCents === null) {
      result.invalid += 1
      continue
    }

    const counterparty = get(row, 'counterparty')
    const item = get(row, 'item')
    // 没有交易单号时用内容生成稳定标识；同一文件内完全相同的记录按出现次序区分。
    let externalId = get(row, 'id')
    if (externalId === '') {
      const base = [time, kind, amountCents, counterparty, item].join('|')
      const nth = (seen.get(base) ?? 0) + 1
      seen.set(base, nth)
      externalId = `${base}#${nth}`
    }

    result.rows.push({
      externalId,
      kind,
      amountCents,
      occurredOn,
      counterparty,
      item,
      method: get(row, 'method'),
      hint: get(row, 'hint'),
    })
    if (result.from === null || occurredOn < result.from) result.from = occurredOn
    if (result.to === null || occurredOn > result.to) result.to = occurredOn
  }

  return result
}

const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04

export async function parseBillFile(bytes: Uint8Array): Promise<ParsedBillFile> {
  const table = isZip(bytes) ? await parseXlsx(bytes) : parseCsv(decodeText(bytes))
  return tableToBill(table)
}
