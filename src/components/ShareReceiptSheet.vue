<script setup lang="ts">
/** 分享小票弹层：预览、隐藏金额、系统分享 / 保存 / 复制。 */
import { onBeforeUnmount, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import type { AiReviewResponse, StatsResponse } from '@shared/contracts'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { monthPeriodLabel } from '@/lib/date'
import { renderShareReceipt } from '@/lib/share-receipt'

const props = defineProps<{ open: boolean; stats: StatsResponse | null }>()
const emit = defineEmits<{ (e: 'update:open', value: boolean): void }>()

const hideAmounts = ref(false)
const blob = ref<Blob | null>(null)
const previewUrl = ref<string | null>(null)
const rendering = ref(false)

function cachedHeadline(month: string): string | null {
  try {
    const raw = localStorage.getItem(`shibei:ai-review:${month}`)
    return raw ? (JSON.parse(raw) as AiReviewResponse).headline ?? null : null
  } catch {
    return null
  }
}

function revoke(): void {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = null
}

async function render(): Promise<void> {
  const stats = props.stats
  if (!stats) return
  rendering.value = true
  try {
    const result = await renderShareReceipt({
      stats,
      hideAmounts: hideAmounts.value,
      headline: cachedHeadline(stats.month),
    })
    revoke()
    blob.value = result
    previewUrl.value = URL.createObjectURL(result)
  } catch {
    toast.error('图片生成失败，请重试')
  } finally {
    rendering.value = false
  }
}

watch([() => props.open, hideAmounts], ([open]) => {
  if (open) void render()
})
onBeforeUnmount(revoke)

const fileName = () => `shibei-${props.stats?.month ?? 'receipt'}.png`

async function share(): Promise<void> {
  if (!blob.value) return
  const file = new File([blob.value], fileName(), { type: 'image/png' })
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: '拾贝记账 · 月度账单' })
    } catch (err) {
      if ((err as Error).name !== 'AbortError') toast.error('分享失败，可改用保存图片')
    }
    return
  }
  toast.message('当前浏览器不支持直接分享，已改为保存图片')
  save()
}

function save(): void {
  if (!previewUrl.value) return
  const a = document.createElement('a')
  a.href = previewUrl.value
  a.download = fileName()
  a.click()
}

async function copy(): Promise<void> {
  if (!blob.value) return
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob.value })])
    toast.success('图片已复制')
  } catch {
    toast.error('当前浏览器不支持复制图片')
  }
}
</script>

<template>
  <Sheet :open="open" @update:open="emit('update:open', $event)">
    <SheetContent side="bottom" class="max-h-[92dvh] overflow-y-auto">
      <SheetHeader>
        <SheetTitle>分享月度小票</SheetTitle>
        <SheetDescription>{{ stats ? monthPeriodLabel(stats.month) : '' }}，图中不含备注与账户</SheetDescription>
      </SheetHeader>

      <div class="space-y-4 px-4 pt-2 pb-6">
        <div class="flex min-h-40 items-center justify-center bg-paper-sunk p-3" :aria-busy="rendering">
          <img v-if="previewUrl" :src="previewUrl" alt="月度小票预览" class="max-h-[52dvh] w-auto" />
          <p v-else class="machine">正在生成…</p>
        </div>

        <label class="flex items-center justify-between gap-3 text-[0.9375rem] text-ink">
          隐藏金额，只显示占比
          <input v-model="hideAmounts" type="checkbox" class="size-5 accent-ink" />
        </label>

        <div class="grid grid-cols-3 gap-2">
          <Button :disabled="!blob || rendering" @click="share">分享</Button>
          <Button variant="outline" :disabled="!blob || rendering" @click="save">保存图片</Button>
          <Button variant="outline" :disabled="!blob || rendering" @click="copy">复制</Button>
        </div>
      </div>
    </SheetContent>
  </Sheet>
</template>
