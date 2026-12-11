<script setup lang="ts">
/** 导入微信支付、支付宝账单：文件在本机解析，只把整理后的记录分批提交。 */
import { ref } from 'vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ApiError } from '@/lib/api'
import { BillFileError, parseBillFile, type ParsedBillFile } from '@/lib/bill-file'
import { syncOffline } from '@/lib/offline'
import { queries } from '@/lib/queries'
import { chunk } from '@/lib/restore'
import { useLedgerStore } from '@/stores/ledger'

const SOURCE_LABELS = { wechat: '微信支付', alipay: '支付宝' } as const

const ledger = useLedgerStore()
const fileInput = ref<HTMLInputElement | null>(null)
const pending = ref<ParsedBillFile | null>(null)
const reading = ref(false)
const running = ref(false)
const progress = ref<{ done: number; total: number } | null>(null)

function onOpenChange(open: boolean): void {
  if (!open && !running.value) pending.value = null
}

async function onFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  reading.value = true
  try {
    const parsed = await parseBillFile(new Uint8Array(await file.arrayBuffer()))
    if (parsed.rows.length === 0) {
      toast.error('文件里没有可导入的收支记录。')
      return
    }
    pending.value = parsed
  } catch (err) {
    toast.error(err instanceof BillFileError ? err.message : '无法读取这个文件，请确认是 CSV 或 XLSX 格式。')
  } finally {
    reading.value = false
  }
}

async function run(): Promise<void> {
  const bill = pending.value
  if (!bill || running.value) return
  if (!navigator.onLine) {
    toast.error('导入需要联网。')
    return
  }
  running.value = true
  progress.value = { done: 0, total: bill.rows.length }
  const sum = { inserted: 0, alreadyImported: 0, duplicates: 0 }
  try {
    // 按日期排序后分批，同一天的记录尽量在同一批里去重。
    const rows = [...bill.rows].sort((a, b) => a.occurredOn.localeCompare(b.occurredOn))
    for (const batch of chunk(rows)) {
      const result = await queries.importBill(bill.source, batch)
      sum.inserted += result.inserted
      sum.alreadyImported += result.alreadyImported
      sum.duplicates += result.duplicates
      progress.value = { done: progress.value.done + batch.length, total: progress.value.total }
    }
    const skipped = [
      sum.duplicates > 0 ? `${sum.duplicates} 笔与已有账目重复` : '',
      sum.alreadyImported > 0 ? `${sum.alreadyImported} 笔之前已导入` : '',
    ].filter(Boolean).join('，')
    toast.success(`已导入 ${sum.inserted} 笔${skipped ? `；跳过 ${skipped}` : ''}`)
    pending.value = null
  } catch (err) {
    const message = err instanceof ApiError ? err.message : '导入失败，请重试。'
    // 已写入的记录有固定 ID，重新导入同一文件会自动跳过。
    toast.error(sum.inserted > 0 ? `${message} 已导入 ${sum.inserted} 笔，重新选择同一文件可继续。` : message)
  } finally {
    running.value = false
    progress.value = null
    await ledger.refresh().catch(() => {})
    ledger.touch()
    void syncOffline()
  }
}
</script>

<template>
  <div>
    <div class="px-5 pt-4">
      <h2 class="font-mono text-[0.9375rem] font-medium text-ink">导入账单</h2>
      <p class="machine mt-1.5 leading-relaxed">
        支持微信支付、支付宝导出的账单文件（CSV 或 XLSX），文件只在本机读取。
      </p>
    </div>

    <div class="px-5 pt-3">
      <div class="h-px bg-rule-soft" role="separator" aria-hidden="true" />
    </div>

    <div class="px-5 pt-4">
      <button
        type="button"
        class="block w-full border border-rule px-4 py-3 text-center text-[0.9375rem] text-ink transition-colors active:bg-paper-sunk disabled:text-ink-faint"
        :disabled="reading"
        @click="fileInput?.click()"
      >
        {{ reading ? '正在读取…' : '选择账单文件' }}
      </button>
      <input
        ref="fileInput"
        type="file"
        accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        class="hidden"
        aria-hidden="true"
        tabindex="-1"
        @change="onFile"
      />
    </div>

    <div class="px-5 pt-4">
      <div class="perf" role="separator" aria-hidden="true" />
    </div>

    <Dialog :open="pending !== null" @update:open="onOpenChange">
      <DialogContent class="max-w-[22rem]">
        <DialogHeader>
          <DialogTitle class="font-mono font-medium">
            导入{{ pending ? SOURCE_LABELS[pending.source] : '' }}账单？
          </DialogTitle>
          <DialogDescription class="text-[0.875rem] leading-relaxed text-ink-soft">
            与已有账目同日、同类型、同金额的记录会跳过。分类按同一商户的历史记录与平台分类推断，导入后可在流水中修改。
          </DialogDescription>
        </DialogHeader>

        <dl v-if="pending" class="space-y-1.5 text-[0.8125rem]">
          <div class="flex justify-between gap-3">
            <dt class="text-ink-soft">日期范围</dt>
            <dd class="num text-ink">{{ pending.from }} 至 {{ pending.to }}</dd>
          </div>
          <div class="flex justify-between gap-3">
            <dt class="text-ink-soft">可导入</dt>
            <dd class="num text-ink">
              支出 {{ pending.rows.filter((row) => row.kind === 'expense').length }} 笔 ·
              收入 {{ pending.rows.filter((row) => row.kind === 'income').length }} 笔
            </dd>
          </div>
          <div v-if="pending.neutral > 0" class="flex justify-between gap-3">
            <dt class="text-ink-soft">不计收支（不导入）</dt>
            <dd class="num text-ink">{{ pending.neutral }} 笔</dd>
          </div>
          <div v-if="pending.closed > 0" class="flex justify-between gap-3">
            <dt class="text-ink-soft">关闭或全额退款（不导入）</dt>
            <dd class="num text-ink">{{ pending.closed }} 笔</dd>
          </div>
          <div v-if="pending.invalid > 0" class="flex justify-between gap-3">
            <dt class="text-ink-soft">无法识别</dt>
            <dd class="num text-ink">{{ pending.invalid }} 笔</dd>
          </div>
        </dl>

        <p v-if="progress" class="machine" aria-live="polite">
          正在导入 {{ progress.done }} / {{ progress.total }}
        </p>

        <DialogFooter class="flex-row justify-end gap-2">
          <Button variant="outline" :disabled="running" @click="pending = null">取消</Button>
          <Button :disabled="running" @click="run">{{ running ? '正在导入' : '导入' }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>
