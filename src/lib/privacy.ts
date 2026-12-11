/** 隐私模式：隐藏页面上的金额，按设备保存在本机；由根元素的 privacy 类驱动 CSS 遮罩。 */
import { ref } from 'vue'

const STORAGE_KEY = 'shibei:privacy'

export const privacyMode = ref(false)

function apply(): void {
  document.documentElement.classList.toggle('privacy', privacyMode.value)
}

export function setPrivacyMode(enabled: boolean): void {
  privacyMode.value = enabled
  try {
    if (enabled) localStorage.setItem(STORAGE_KEY, '1')
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // 存不进去只是下次回到默认显示
  }
  apply()
}

export function togglePrivacyMode(): void {
  setPrivacyMode(!privacyMode.value)
}

/** 挂载前调用一次，避免首帧露出金额。 */
export function installPrivacy(): void {
  try {
    privacyMode.value = localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    privacyMode.value = false
  }
  apply()
}
