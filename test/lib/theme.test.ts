// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { installTheme, resolveDark, setThemePreference, themePreference } from '@/lib/theme'

const css = readFileSync(join(process.cwd(), 'src', 'assets', 'main.css'), 'utf8')

function mockSystem(dark: boolean) {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: dark, addEventListener: vi.fn() })))
}

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  document.documentElement.classList.remove('dark')
})

describe('外观偏好', () => {
  test('跟随系统时按系统设置，显式选择优先', () => {
    expect(resolveDark('system', true)).toBe(true)
    expect(resolveDark('system', false)).toBe(false)
    expect(resolveDark('light', true)).toBe(false)
    expect(resolveDark('dark', false)).toBe(true)
  })

  test('偏好写入本机，跟随系统时不留存储', () => {
    mockSystem(false)
    installTheme()
    expect(themePreference.value).toBe('system')
    expect(document.documentElement.classList.contains('dark')).toBe(false)

    setThemePreference('dark')
    expect(localStorage.getItem('shibei:theme')).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    setThemePreference('system')
    expect(localStorage.getItem('shibei:theme')).toBeNull()
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  test('启动时读取已保存的偏好', () => {
    mockSystem(false)
    localStorage.setItem('shibei:theme', 'dark')
    installTheme()
    expect(themePreference.value).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })
})

describe('深色主题令牌', () => {
  const dark = css.match(/:root\.dark \{([\s\S]*?)\}/)?.[1] ?? ''

  test('深色块覆盖全部纸墨令牌', () => {
    for (const name of ['counter', 'paper', 'paper-sunk', 'ink', 'ink-soft', 'ink-faint', 'rule', 'rule-soft', 'perf', 'nav', 'nav-fg']) {
      expect(dark, `深色主题缺少 --${name}`).toMatch(new RegExp(`--${name}:\\s*#[0-9a-f]{6}`))
    }
  })

  test('深色撕边图形的填充与深色纸色一致', () => {
    const paper = /--paper:\s*(#[0-9a-f]{6})/.exec(dark)![1]
    for (const side of ['top', 'bottom']) {
      const svg = readFileSync(join(process.cwd(), 'public', `receipt-tooth-${side}-dark.svg`), 'utf8')
      expect(svg).toContain(`fill="${paper}"`)
    }
  })
})
