<script setup lang="ts">
/** 记账提醒：每晚 9 点当天未记账时推送。iOS 需添加到主屏幕（16.4+）后才能订阅。 */
import { onMounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/lib/api'
import { queries } from '@/lib/queries'

const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
const publicKey = ref<string | null>(null)
const subscribed = ref(false)
const loading = ref(true)
const busy = ref(false)

/** VAPID 公钥是 base64url，订阅接口需要字节数组。 */
function toBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

onMounted(async () => {
  if (!supported) {
    loading.value = false
    return
  }
  try {
    publicKey.value = (await queries.pushConfig()).publicKey
    const registration = await navigator.serviceWorker.getRegistration()
    subscribed.value = Boolean(await registration?.pushManager.getSubscription())
  } catch {
    // 读取失败时按未开启处理，不阻塞设置页。
  } finally {
    loading.value = false
  }
})

async function enable(): Promise<void> {
  if (!publicKey.value || busy.value) return
  busy.value = true
  try {
    if ((await Notification.requestPermission()) !== 'granted') {
      toast.error('通知权限未开启，请在系统设置中允许通知。')
      return
    }
    const registration = await navigator.serviceWorker.ready
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: toBytes(publicKey.value),
    })
    await queries.subscribePush(subscription.toJSON())
    subscribed.value = true
    toast.success('已开启记账提醒')
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '开启失败，请稍后重试。')
  } finally {
    busy.value = false
  }
}

async function disable(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    const subscription = await registration?.pushManager.getSubscription()
    if (subscription) {
      await queries.unsubscribePush(subscription.endpoint)
      await subscription.unsubscribe()
    }
    subscribed.value = false
    toast.success('已关闭记账提醒')
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '关闭失败，请稍后重试。')
  } finally {
    busy.value = false
  }
}

async function sendTest(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    const result = await queries.testPush()
    toast.success(result.sent > 0 ? '测试通知已发送' : '没有可用的订阅设备')
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '发送失败，请稍后重试。')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div>
    <h2 class="font-mono text-[0.9375rem] font-medium text-ink">记账提醒</h2>
    <p class="pt-2 text-[0.8125rem] leading-relaxed text-ink-soft">
      每晚 9 点，当天还没记账时推送一条提醒。iPhone 需先将本应用添加到主屏幕（iOS 16.4 及以上）。
    </p>

    <div class="pt-3">
      <p v-if="loading" class="machine">正在读取状态</p>
      <p v-else-if="!supported" class="text-[0.8125rem] text-ink-faint">当前浏览器不支持推送通知。</p>
      <p v-else-if="!publicKey" class="text-[0.8125rem] text-ink-faint">服务端尚未配置推送密钥（VAPID）。</p>
      <div v-else class="flex flex-wrap gap-2">
        <Button v-if="!subscribed" size="sm" class="cursor-pointer" :disabled="busy" @click="enable">开启提醒</Button>
        <template v-else>
          <Button variant="outline" size="sm" class="cursor-pointer" :disabled="busy" @click="sendTest">发送测试通知</Button>
          <Button variant="outline" size="sm" class="cursor-pointer" :disabled="busy" @click="disable">关闭提醒</Button>
        </template>
      </div>
    </div>
  </div>
</template>
