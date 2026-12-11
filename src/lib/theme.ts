/** 外观偏好：跟随系统、浅色或深色，按设备保存在本机。 */
import { ref } from 'vue'

export type ThemePreference = 'system' | 'light' | 'dark'

const STORAGE_KEY = 'shibei:theme'
const DARK_QUERY = '(prefers-color-scheme: dark)'

export const themePreference = ref<ThemePreference>('system')

function readPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    return stored === 'light' || stored === 'dark' ? stored : 'system'
  } catch {
    return 'system'
  }
}

function systemPrefersDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches
}

export function resolveDark(preference: ThemePreference, systemDark: boolean): boolean {
  return preference === 'dark' || (preference === 'system' && systemDark)
}

/** 状态栏颜色跟随台面色。 */
function syncThemeColor(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (!meta) return
  const counter = getComputedStyle(document.documentElement).getPropertyValue('--counter').trim()
  if (counter) meta.content = counter
}

function apply(): void {
  const dark = resolveDark(themePreference.value, systemPrefersDark())
  document.documentElement.classList.toggle('dark', dark)
  syncThemeColor()
}

export function setThemePreference(preference: ThemePreference): void {
  themePreference.value = preference
  try {
    if (preference === 'system') localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, preference)
  } catch {
    // 存不进去只是下次回到跟随系统
  }
  apply()
}

let installed = false

/** 挂载前调用一次，避免首帧闪现另一种主题。 */
export function installTheme(): void {
  themePreference.value = readPreference()
  apply()
  if (installed || typeof window.matchMedia !== 'function') return
  installed = true
  window.matchMedia(DARK_QUERY).addEventListener?.('change', () => {
    if (themePreference.value === 'system') apply()
  })
}
