/**
 * 记账键盘的加减算式，例如「12.5+3-0.5」。
 *
 * 每个加数沿用单个金额的输入限制（最多 9 位整数、2 位小数），
 * 结果按整数分计算，不经过浮点数。
 */
import { centsToInputValue, parseYuanToCents, sanitizeAmountInput } from './money'

export const OPERATORS = ['+', '-'] as const
export type Operator = (typeof OPERATORS)[number]

const isOperator = (ch: string | undefined): ch is Operator => ch === '+' || ch === '-'

/** 算式里最多几个加数，防止误触产生超长算式 */
export const MAX_TERMS = 12

export function hasOperator(expression: string): boolean {
  return /[+-]/.test(expression)
}

function lastOperand(expression: string): { head: string; operand: string } {
  const at = Math.max(expression.lastIndexOf('+'), expression.lastIndexOf('-'))
  return { head: expression.slice(0, at + 1), operand: expression.slice(at + 1) }
}

/** 按下一个数字、小数点或加减号后的算式。 */
export function appendKey(expression: string, key: string): string {
  if (isOperator(key)) {
    if (expression === '') return ''
    if (isOperator(expression.at(-1))) return expression.slice(0, -1) + key
    if (expression.endsWith('.')) return expression.slice(0, -1) + key
    if ((expression.match(/[+-]/g)?.length ?? 0) + 1 >= MAX_TERMS) return expression
    return expression + key
  }
  if (!/^[\d.]$/.test(key)) return expression

  const { head, operand } = lastOperand(expression)
  const raw = operand + key
  // 以小数点开头时补一个 0，否则会显示成一个孤零零的「.」
  return head + sanitizeAmountInput(raw.startsWith('.') ? `0${raw}` : raw)
}

/** 算式结果（分）。末尾多余的运算符忽略；无法解析时返回 null。 */
export function evaluateCents(expression: string): number | null {
  const trimmed = expression.replace(/[+-]$/, '')
  if (trimmed === '') return null
  let total = 0
  for (const match of trimmed.matchAll(/([+-]?)([^+-]*)/g)) {
    if (match[0] === '') continue
    const cents = parseYuanToCents(match[2] ?? '')
    if (cents === null) return null
    total += match[1] === '-' ? -cents : cents
  }
  return total
}

/** 按「=」：结果为正时换成结果，否则保留算式让用户修改。 */
export function collapse(expression: string): string {
  const cents = evaluateCents(expression)
  return cents !== null && cents > 0 ? centsToInputValue(cents) : expression
}
