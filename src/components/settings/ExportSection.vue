<script setup lang="ts">
/** 导出使用浏览器原生下载；恢复为合并写入，不删除也不覆盖现有账目。 */
import { computed, ref } from 'vue'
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
import { syncOffline } from '@/lib/offline'
import { queries } from '@/lib/queries'
import { BackupFormatError, chunk, mapBackupTransactions, parseBackup, type ParsedBackup } from '@/lib/restore'
import { useLedgerStore } from '@/stores/ledger'

const ledger = useLedgerStore()
const fileInput = ref<HTMLInputElement | null>(null)
const pending = ref<ParsedBackup | null>(null)
const running = ref(false)
const progress = ref<{ done: number; total: number } | null>(null)

const confirmOpen = computed({
  get: () => pending.value !== null,
  set: (value: boolean) => {
    if (!value && !running.value) pending.value = null
  },
})

function pickFile(): void {
  fileInput.value?.click()
}

async function onFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    pending.value = parseBackup(await file.text())
  } catch (err) {
    toast.error(err instanceof BackupFormatError ? err.message : '无法读取这个文件。')
  }
}

async function restore(): Promise<void> {
  const backup = pending.value
  if (!backup || running.value) return
  if (!navigator.onLine) {
    toast.error('恢复需要联网。')
    return
  }
  running.value = true
  progress.value = { done: 0, total: backup.transactions.length }
  let inserted = 0
  let skipped = 0
  try {
    const maps = await queries.restoreCatalog(backup.catalog)
    for (const batch of chunk(mapBackupTransactions(backup, maps))) {
      const result = await queries.restoreTransactions(batch)
      inserted += result.inserted
      skipped += result.skipped
      progress.value = { done: progress.value.done + batch.length, total: progress.value.total }
    }
    toast.success(`已恢复 ${inserted} 笔${skipped > 0 ? `，跳过 ${skipped} 笔已存在或无法对应的记录` : ''}`)
    pending.value = null
  } catch (err) {
    const message = err instanceof ApiError ? err.message : '恢复失败，请重试。'
    // 已写入的部分按 ID 去重，重新恢复同一文件不会重复记账。
    toast.error(inserted > 0 ? `${message} 已恢复 ${inserted} 笔，可重新选择同一文件继续。` : message)
  } finally {
    running.value = false
    progress.value = null
    await ledger.refresh().catch(() => {})
    ledger.touch()
    void syncOffline()
  }
}
</script>

<!-- 使用浏览器原生下载，入口注明金额单位。 -->
<template>
  <div>
    <div class="px-5 pt-4">
      <h2 class="font-mono text-[0.9375rem] font-medium text-ink">导出</h2>
    </div>

    <div class="px-5 pt-3">
      <div class="h-px bg-rule-soft" role="separator" aria-hidden="true" />
    </div>

    <div class="space-y-3 px-5 pt-4">
      <a
        href="/api/export?format=json"
        download
        class="block border-2 border-ink px-4 py-3 text-center text-[0.9375rem] font-medium text-ink transition-colors active:bg-paper-sunk"
      >
        导出全部数据（JSON）
      </a>

      <a
        href="/api/export?format=csv"
        download
        class="mt-5 block border border-rule px-4 py-3 text-center text-[0.9375rem] text-ink transition-colors active:bg-paper-sunk"
      >
        导出流水表（CSV）
      </a>

      <button
        type="button"
        class="mt-5 block w-full border border-rule px-4 py-3 text-center text-[0.9375rem] text-ink transition-colors active:bg-paper-sunk"
        @click="pickFile"
      >
        从 JSON 备份恢复
      </button>
      <input
        ref="fileInput"
        type="file"
        accept="application/json,.json"
        class="hidden"
        aria-hidden="true"
        tabindex="-1"
        @change="onFile"
      />
    </div>

    <div class="px-5 pt-4">
      <div class="perf" role="separator" aria-hidden="true" />
    </div>

    <Dialog v-model:open="confirmOpen">
      <DialogContent class="max-w-[22rem]">
        <DialogHeader>
          <DialogTitle class="font-mono font-medium">从备份恢复？</DialogTitle>
          <DialogDescription class="text-[0.875rem] leading-relaxed text-ink-soft">
            合并写入，不删除也不覆盖现有账目。同名的账户与分类会合并，已存在的流水自动跳过。
          </DialogDescription>
        </DialogHeader>
        <dl v-if="pending" class="space-y-1.5 text-[0.8125rem]">
          <div class="flex justify-between gap-3">
            <dt class="text-ink-soft">导出时间</dt>
            <dd class="num text-ink">{{ pending.exportedAt?.slice(0, 10) ?? '—' }}</dd>
          </div>
          <div class="flex justify-between gap-3">
            <dt class="text-ink-soft">流水</dt>
            <dd class="num text-ink">{{ pending.transactions.length }} 笔</dd>
          </div>
          <div class="flex justify-between gap-3">
            <dt class="text-ink-soft">账户 / 分类</dt>
            <dd class="num text-ink">{{ pending.catalog.accounts.length }} / {{ pending.catalog.categories.length }}</dd>
          </div>
        </dl>
        <p v-if="progress" class="machine" aria-live="polite">
          正在恢复 {{ progress.done }} / {{ progress.total }}
        </p>
        <DialogFooter class="flex-row justify-end gap-2">
          <Button variant="outline" :disabled="running" @click="pending = null">取消</Button>
          <Button :disabled="running" @click="restore">{{ running ? '正在恢复' : '恢复' }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>
