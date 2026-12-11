import { describe, expect, test } from 'vitest'
import { appendKey, collapse, evaluateCents, hasOperator, MAX_TERMS } from '@/lib/amount-expression'

const type = (keys: string, start = '') => [...keys].reduce(appendKey, start)

describe('算式输入', () => {
  test('数字与小数点沿用单个金额的限制', () => {
    expect(type('12.345')).toBe('12.34')
    expect(type('.5')).toBe('0.5')
    expect(type('1234567890')).toBe('123456789')
    expect(type('1..2')).toBe('1.2')
  })

  test('每个加数单独限制位数', () => {
    expect(type('1.25+3.999')).toBe('1.25+3.99')
    expect(type('9+.5')).toBe('9+0.5')
  })

  test('开头不能是运算符，连续运算符替换上一个，悬空小数点被去掉', () => {
    expect(type('+')).toBe('')
    expect(type('5+-')).toBe('5-')
    expect(type('5.+')).toBe('5+')
  })

  test('加数数量有上限', () => {
    const long = type('1+'.repeat(MAX_TERMS + 3))
    expect(long.match(/\+/g)!.length).toBe(MAX_TERMS - 1)
  })

  test('不认识的按键原样返回', () => {
    expect(appendKey('12', '*')).toBe('12')
  })
})

describe('算式求值', () => {
  test('按整数分计算，没有浮点误差', () => {
    expect(evaluateCents('0.1+0.2')).toBe(30)
    expect(evaluateCents('12.5+3-0.5')).toBe(1500)
    expect(evaluateCents('10-')).toBe(1000)
    expect(evaluateCents('5-8')).toBe(-300)
    expect(evaluateCents('')).toBeNull()
    expect(hasOperator('12')).toBe(false)
    expect(hasOperator('12+')).toBe(true)
  })

  test('等号把正数结果换成金额，非正数保留算式', () => {
    expect(collapse('12.5+3-0.5')).toBe('15.00')
    expect(collapse('5-8')).toBe('5-8')
    expect(collapse('5-5')).toBe('5-5')
  })
})
