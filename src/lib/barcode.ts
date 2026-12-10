/** 根据账单编号生成固定条宽（1–4），仅用于展示，不支持扫码。 */
export function barsFor(value: string, count = 46): number[] {
  let hash = 2166136261
  for (const char of value) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 16777619)
  }

  const bars: number[] = []
  for (let i = 0; i < count; i += 1) {
    hash = Math.imul(hash ^ (hash >>> 15), 2246822507)
    hash ^= hash >>> 13
    // 避免 0 宽，否则两段留白会连在一起
    bars.push(((hash >>> 11) & 3) + 1)
  }
  return bars
}
