<script setup lang="ts">
/** AI 看账：手动触发，结果按月缓存在本地，可重新生成。 */
import { computed, ref, watch } from 'vue'
import type { AiReviewMood, AiReviewResponse } from '@shared/contracts'
import { queries } from '@/lib/queries'
import { monthPeriodLabel } from '@/lib/date'
import ReceiptHead from '@/components/receipt/ReceiptHead.vue'
import ReceiptPaper from '@/components/receipt/ReceiptPaper.vue'
import ReceiptRule from '@/components/receipt/ReceiptRule.vue'
import { Button } from '@/components/ui/button'

const props = defineProps<{ month: string }>()

const STORAGE_PREFIX = 'shibei:ai-review:'
const MOOD_LABEL: Record<AiReviewMood, string> = {
  great: '结余可观',
  steady: '平稳',
  careful: '留意',
  alert: '超支预警',
}

const review = ref<AiReviewResponse | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
const notConfigured = ref(false)

function readCache(month: string): AiReviewResponse | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + month)
    return raw ? (JSON.parse(raw) as AiReviewResponse) : null
  } catch {
    return null
  }
}

watch(
  () => props.month,
  (month) => {
    review.value = readCache(month)
    error.value = null
    notConfigured.value = false
  },
  { immediate: true },
)

async function generate(): Promise<void> {
  if (loading.value) return
  if (!navigator.onLine) {
    error.value = 'AI 点评需要联网，请连接网络后再试。'
    return
  }
  const month = props.month
  loading.value = true
  error.value = null
  notConfigured.value = false
  try {
    const result = await queries.aiReview(month)
    try {
      localStorage.setItem(STORAGE_PREFIX + month, JSON.stringify(result))
    } catch {
      // 存储满或被禁用时只保留内存结果
    }
    if (props.month === month) review.value = result
  } catch (err) {
    const code = (err as { code?: string }).code
    if (code === 'ai_not_configured') notConfigured.value = true
    else error.value = err instanceof Error ? err.message : '点评生成失败，请重试。'
  } finally {
    loading.value = false
  }
}

const moodLabel = computed(() => (review.value ? MOOD_LABEL[review.value.mood] : null))

defineExpose({ review })
</script>

<template>
  <ReceiptPaper>
    <ReceiptHead title="AI 看账" :subtitle="monthPeriodLabel(month)" align="between">
      <template #aside>
        <span
          v-if="moodLabel"
          class="shrink-0 rotate-[-6deg] whitespace-nowrap border-2 border-ink/80 px-2 py-0.5 text-[0.6875rem] leading-none tracking-[0.12em] text-ink"
          data-ai-mood
        >{{ moodLabel }}</span>
      </template>
    </ReceiptHead>
    <ReceiptRule class="mt-3" variant="perf" />

    <div class="pt-3" :aria-busy="loading">
      <template v-if="notConfigured">
        <p class="machine leading-relaxed">还没有启用 AI 渠道。到设置里配置一个模型后，就能生成本月点评。</p>
        <RouterLink to="/settings" class="mt-3 inline-block underline underline-offset-4 text-[0.8125rem]">前往设置</RouterLink>
      </template>

      <p v-else-if="loading" class="machine py-6 text-center">正在翻看本月账本…</p>

      <template v-else-if="review">
        <p class="text-[1rem] font-medium text-ink" data-ai-headline>{{ review.headline }}</p>
        <p class="mt-2 text-[0.8125rem] leading-relaxed text-ink-soft">{{ review.summary }}</p>

        <template v-if="review.highlights.length">
          <p class="receipt-label mt-4">本月观察</p>
          <ul class="mt-1.5 space-y-1.5">
            <li v-for="(item, i) in review.highlights" :key="`h${i}`" class="flex gap-2 text-[0.8125rem] text-ink">
              <span class="machine shrink-0">{{ String(i + 1).padStart(2, '0') }}</span>{{ item }}
            </li>
          </ul>
        </template>

        <template v-if="review.suggestions.length">
          <p class="receipt-label mt-4">小建议</p>
          <ul class="mt-1.5 space-y-1.5">
            <li v-for="(item, i) in review.suggestions" :key="`s${i}`" class="flex gap-2 text-[0.8125rem] text-ink">
              <span class="machine shrink-0">→</span>{{ item }}
            </li>
          </ul>
        </template>

        <p class="machine mt-4">
          {{ review.generated ? '由 AI 根据汇总数字生成，仅供参考' : '记录较少，暂用默认提示' }}
        </p>
      </template>

      <p v-else class="machine leading-relaxed">
        让 AI 读一读本月的汇总数字，写一段点评。只发送合计与分类占比，不发送明细和备注。
      </p>

      <p v-if="error" class="alert mt-3 text-[0.8125rem]">{{ error }}</p>

      <Button
        v-if="!notConfigured"
        variant="outline"
        class="mt-4 w-full"
        :disabled="loading"
        @click="generate()"
      >{{ review ? '重新生成' : '生成点评' }}</Button>
    </div>
  </ReceiptPaper>
</template>
