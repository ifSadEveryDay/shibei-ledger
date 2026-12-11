// @vitest-environment node
import { deflateRawSync } from 'node:zlib'
import { describe, expect, test } from 'vitest'
import { BillFileError, decodeText, parseAmount, parseBillDate, parseBillFile, parseCsv } from '@/lib/bill-file'

const WECHAT_CSV = [
  '微信支付账单明细,,,,,,,,,,',
  '微信昵称：[某人],,,,,,,,,,',
  '起始时间：[2026-11-01 00:00:00] 终止时间：[2026-11-30 23:59:59],,,,,,,,,,',
  '----------------------微信支付账单明细列表--------------------,,,,,,,,,,',
  '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
  '2026-11-30 12:01:02,商户消费,美团,"美团订单-黄焖鸡,加饭",支出,¥28.50,零钱,支付成功,4200001234\t,1234\t,/',
  '2026-11-29 09:00:00,微信红包,张三,/,收入,¥66.00,/,已存入零钱,1000039901\t,/,/',
  '2026-11-28 20:00:00,零钱提现,招商银行(1234),/,/,¥100.00,零钱,提现已到账,1000039902\t,/,/',
  '2026-11-27 10:00:00,商户消费,某店,商品,支出,¥10.00,招商银行储蓄卡(1234),已全额退款,4200009999\t,/,/',
  '2026-11-26 10:00:00,商户消费,某店,商品,支出,¥1,234.00,零钱,支付成功,4200008888\t,/,/',
].join('\r\n')

const ALIPAY_CSV = [
  '------------------------------------------------------------------------------------',
  '导出信息：',
  '支付宝（中国）网络技术有限公司  电子客户回单',
  '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注,',
  '2026/11/30 08:00,餐饮美食,早阳肉包,/,早餐,支出,6.00,花呗,交易成功,2026113022001,T1,,',
  '2026/11/29 08:00,投资理财,余额宝,/,收益发放,不计收支,0.12,余额宝,交易成功,2026112922002,,,',
  '2026/11/28 08:00,交通出行,滴滴出行,/,快车,支出,23.40,中信银行储蓄卡(5678),交易关闭,2026112822003,,,',
  '2026/11/27 08:00,退款,某店,/,退款-商品,收入,9.90,余额,退款成功,,,,',
].join('\n')

const utf8 = (text: string) => new TextEncoder().encode(text)

describe('基础解析', () => {
  test('CSV 支持引号、转义引号与 CRLF', () => {
    expect(parseCsv('a,"b,c","d""e"\r\n1,2,3')).toEqual([['a', 'b,c', 'd"e'], ['1', '2', '3']])
  })

  test('UTF-8 解码失败时按 GB18030 解码', () => {
    // 「支付宝」的 GBK 编码
    expect(decodeText(new Uint8Array([0xd6, 0xa7, 0xb8, 0xb6, 0xb1, 0xa6]))).toBe('支付宝')
    expect(decodeText(utf8('\uFEFF微信'))).toBe('微信')
  })

  test('金额与日期', () => {
    expect(parseAmount('¥28.50')).toBe(2850)
    expect(parseAmount('￥1,234.5')).toBe(123450)
    expect(parseAmount('0.00')).toBeNull()
    expect(parseAmount('abc')).toBeNull()
    expect(parseBillDate('2026/1/5 08:00')).toBe('2026-01-05')
    expect(parseBillDate('2026-02-30 08:00')).toBeNull()
  })
})

describe('微信支付账单', () => {
  test('识别来源，跳过不计收支与全额退款，保留交易单号', async () => {
    const bill = await parseBillFile(utf8(WECHAT_CSV))
    expect(bill.source).toBe('wechat')
    expect(bill.neutral).toBe(1)
    expect(bill.closed).toBe(1)
    // 「¥1,234.00」未加引号被逗号拆开，金额识别失败
    expect(bill.invalid).toBe(1)
    expect(bill.rows).toEqual([
      {
        externalId: '4200001234', kind: 'expense', amountCents: 2850, occurredOn: '2026-11-30',
        counterparty: '美团', item: '美团订单-黄焖鸡,加饭', method: '零钱', hint: '商户消费',
      },
      {
        externalId: '1000039901', kind: 'income', amountCents: 6600, occurredOn: '2026-11-29',
        counterparty: '张三', item: '', method: '', hint: '微信红包',
      },
    ])
    expect([bill.from, bill.to]).toEqual(['2026-11-29', '2026-11-30'])
  })
})

describe('支付宝账单', () => {
  test('识别来源与列名差异；缺少单号时生成稳定标识', async () => {
    const bill = await parseBillFile(utf8(ALIPAY_CSV))
    expect(bill.source).toBe('alipay')
    expect(bill.neutral).toBe(1)
    expect(bill.closed).toBe(1)
    expect(bill.rows.map((row) => [row.kind, row.amountCents, row.counterparty, row.method, row.hint])).toEqual([
      ['expense', 600, '早阳肉包', '花呗', '餐饮美食'],
      ['income', 990, '某店', '余额', '退款'],
    ])
    expect(bill.rows[0]!.externalId).toBe('2026113022001')
    expect(bill.rows[1]!.externalId).toBe('2026/11/27 08:00|income|990|某店|退款-商品#1')
    // 同一内容再解析一次，标识不变
    expect((await parseBillFile(utf8(ALIPAY_CSV))).rows[1]!.externalId).toBe(bill.rows[1]!.externalId)
  })

  test('非账单文件给出明确错误', async () => {
    await expect(parseBillFile(utf8('a,b,c\n1,2,3'))).rejects.toThrow(BillFileError)
  })
})

/** 生成只含共享字符串与工作表的最小 XLSX。 */
function makeXlsx(rows: Array<Array<string | number>>): Uint8Array {
  const strings: string[] = []
  const cellXml = rows.map((row, r) => `<row r="${r + 1}">${row.map((value, c) => {
    const ref = `${String.fromCharCode(65 + c)}${r + 1}`
    if (typeof value === 'number') return `<c r="${ref}" s="1"><v>${value}</v></c>`
    strings.push(value)
    return `<c r="${ref}" t="s"><v>${strings.length - 1}</v></c>`
  }).join('')}</row>`).join('')
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const files: Array<[string, string]> = [
    ['xl/sharedStrings.xml', `<sst>${strings.map((s) => `<si><t>${escape(s)}</t></si>`).join('')}</sst>`],
    ['xl/worksheets/sheet1.xml', `<worksheet><sheetData>${cellXml}</sheetData></worksheet>`],
  ]

  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, content] of files) {
    const nameBytes = Buffer.from(name)
    const data = deflateRawSync(Buffer.from(content))
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt16LE(nameBytes.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, data)
    centrals.push(central, nameBytes)
    offset += 30 + nameBytes.length + data.length
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, ...centrals, end]))
}

describe('XLSX 账单', () => {
  test('读取共享字符串、日期序列号与 & 转义', async () => {
    // 46356.5 = 2026-11-30 12:00:00
    const bytes = makeXlsx([
      ['微信支付账单明细'],
      ['交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号'],
      [46356.5, '商户消费', 'A&B 咖啡', '拿铁', '支出', '¥18.00', '零钱', '支付成功', '4200007777'],
    ])
    const bill = await parseBillFile(bytes)
    expect(bill.source).toBe('wechat')
    expect(bill.rows).toEqual([expect.objectContaining({
      occurredOn: '2026-11-30', counterparty: 'A&B 咖啡', amountCents: 1800, externalId: '4200007777',
    })])
  })
})
