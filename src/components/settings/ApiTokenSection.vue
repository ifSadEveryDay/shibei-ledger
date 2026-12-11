<script setup lang="ts">
/** 外部访问令牌：供快捷指令自动记账与小组件读取摘要，明文只在创建后显示一次。 */
import { computed, onMounted, ref } from 'vue'
import { Copy, Plus } from '@lucide/vue'
import { toast } from 'vue-sonner'
import SegmentedControl from '@/components/SegmentedControl.vue'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useResource } from '@/composables/useResource'
import { ApiError } from '@/lib/api'
import { friendlyDateKey, toDateKey } from '@/lib/date'
import { queries } from '@/lib/queries'
import { API_TOKEN_SCOPE_LABELS, type ApiTokenScope } from '@shared/domain'
import type { ApiTokenDto } from '@shared/contracts'

const page = useResource(() => queries.apiTokens())
const tokens = computed(() => page.data.value?.tokens ?? [])

onMounted(() => {
  void page.load()
})

const SCOPES: { value: ApiTokenScope; label: string }[] = [
  { value: 'ocr', label: API_TOKEN_SCOPE_LABELS.ocr },
  { value: 'read', label: API_TOKEN_SCOPE_LABELS.read },
]

const createOpen = ref(false)
const name = ref('')
const scope = ref<ApiTokenScope>('ocr')
const creating = ref(false)
const createdSecret = ref<string | null>(null)
const createdScope = ref<ApiTokenScope>('ocr')

const deleting = ref<ApiTokenDto | null>(null)
const deleteBusy = ref(false)

const origin = typeof window === 'undefined' ? '' : window.location.origin

function openCreate(): void {
  name.value = ''
  scope.value = 'ocr'
  createdSecret.value = null
  createOpen.value = true
}

async function create(): Promise<void> {
  const trimmed = name.value.trim()
  if (trimmed === '' || creating.value) return
  creating.value = true
  try {
    const result = await queries.createApiToken({ name: trimmed, scope: scope.value })
    createdSecret.value = result.secret
    createdScope.value = result.token.scope
    void page.load()
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '创建失败，请重试。')
  } finally {
    creating.value = false
  }
}

async function copySecret(): Promise<void> {
  if (createdSecret.value === null) return
  try {
    await navigator.clipboard.writeText(createdSecret.value)
    toast.success('已复制')
  } catch {
    toast.error('复制失败，请长按令牌手动复制。')
  }
}

async function confirmDelete(): Promise<void> {
  const target = deleting.value
  if (!target || deleteBusy.value) return
  deleteBusy.value = true
  try {
    await queries.deleteApiToken(target.id)
    toast.success('已吊销')
    deleting.value = null
    void page.load()
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '吊销失败，请重试。')
  } finally {
    deleteBusy.value = false
  }
}

function lastUsedText(token: ApiTokenDto): string {
  return token.lastUsedAt ? `最近使用 ${friendlyDateKey(toDateKey(new Date(token.lastUsedAt)))}` : '尚未使用'
}
</script>

<template>
  <div>
    <div class="px-5 pt-4">
      <div class="flex items-baseline justify-between gap-3">
        <h2 class="font-mono text-[0.9375rem] font-medium text-ink">访问令牌</h2>
        <button
          type="button"
          class="-my-2 flex min-h-6 items-center gap-1 py-2 text-[0.75rem] text-ink-soft"
          @click="openCreate"
        >
          <Plus :size="13" :stroke-width="2" aria-hidden="true" />
          添加
        </button>
      </div>
      <p class="machine mt-1.5 leading-relaxed">
        快捷指令与小组件请使用令牌，不要填写登录用的访问密钥。
      </p>
    </div>

    <div class="px-5 pt-3">
      <div class="h-px bg-rule-soft" role="separator" aria-hidden="true" />
    </div>

    <div v-if="page.error.value" class="px-5 py-4">
      <p class="alert text-[0.8125rem]">{{ page.error.value }}</p>
      <Button variant="outline" size="sm" class="mt-3" @click="page.load()">重试</Button>
    </div>

    <p v-else-if="page.initial.value" class="px-5 py-4 text-[0.8125rem] text-ink-faint">
      正在加载令牌…
    </p>

    <div v-else-if="tokens.length > 0" class="divide-y divide-rule-soft px-5 py-1 pb-4">
      <div v-for="token in tokens" :key="token.id" class="flex items-start justify-between gap-3 py-3">
        <div class="min-w-0 flex-1">
          <span class="block truncate text-[0.9375rem] text-ink">{{ token.name }}</span>
          <span class="machine mt-1 block truncate">
            {{ API_TOKEN_SCOPE_LABELS[token.scope] }} · {{ token.tokenPrefix }}… · {{ lastUsedText(token) }}
          </span>
        </div>
        <button
          type="button"
          class="machine relative shrink-0 pt-0.5 underline decoration-rule decoration-1 underline-offset-2 after:absolute after:-inset-x-2 after:-inset-y-1.5 after:content-['']"
          :aria-label="`吊销${token.name}`"
          @click="deleting = token"
        >
          吊销
        </button>
      </div>
    </div>

    <p v-else class="px-5 py-4 text-[0.8125rem] text-ink-faint">
      暂无令牌
    </p>

    <Dialog v-model:open="createOpen">
      <DialogContent class="max-w-[22rem]">
        <DialogHeader>
          <DialogTitle class="font-mono font-medium">
            {{ createdSecret ? '令牌已创建' : '添加令牌' }}
          </DialogTitle>
          <DialogDescription class="text-[0.875rem] leading-relaxed text-ink-soft">
            {{ createdSecret ? '令牌只显示这一次，关闭后无法再查看。' : '每个令牌只有一种权限，可随时吊销。' }}
          </DialogDescription>
        </DialogHeader>

        <template v-if="createdSecret === null">
          <div class="space-y-3">
            <Input v-model="name" maxlength="40" placeholder="名称，例如 iPhone 快捷指令" aria-label="令牌名称" />
            <SegmentedControl v-model="scope" :options="SCOPES" label="令牌权限" id-prefix="token-scope" />
            <p class="machine leading-relaxed">
              {{ scope === 'ocr' ? '只能调用自动记账接口写入账目。' : '只能读取当月支出与预算摘要。' }}
            </p>
          </div>
          <DialogFooter class="flex-row justify-end gap-2">
            <Button variant="outline" @click="createOpen = false">取消</Button>
            <Button :disabled="creating || name.trim() === ''" @click="create">
              {{ creating ? '正在创建' : '创建' }}
            </Button>
          </DialogFooter>
        </template>

        <template v-else>
          <div class="space-y-3">
            <p class="num break-all border border-rule bg-paper-sunk px-3 py-2 text-[0.8125rem] text-ink select-all">
              {{ createdSecret }}
            </p>
            <div class="machine space-y-1 leading-relaxed">
              <template v-if="createdScope === 'ocr'">
                <p>快捷指令请求头：Authorization: Bearer 令牌</p>
                <p class="break-all">POST {{ origin }}/api/transactions/ocr</p>
              </template>
              <template v-else>
                <p>请求头：Authorization: Bearer 令牌</p>
                <p class="break-all">GET {{ origin }}/api/widget?format=text</p>
              </template>
            </div>
          </div>
          <DialogFooter class="flex-row justify-end gap-2">
            <Button variant="outline" @click="copySecret">
              <Copy :size="14" aria-hidden="true" />
              复制
            </Button>
            <Button @click="createOpen = false">完成</Button>
          </DialogFooter>
        </template>
      </DialogContent>
    </Dialog>

    <Dialog :open="deleting !== null" @update:open="(value) => { if (!value) deleting = null }">
      <DialogContent class="max-w-[20rem]">
        <DialogHeader>
          <DialogTitle class="font-mono font-medium">吊销这个令牌？</DialogTitle>
          <DialogDescription class="text-[0.875rem] leading-relaxed text-ink-soft">
            吊销后，使用「{{ deleting?.name }}」的快捷指令或小组件将无法访问。
          </DialogDescription>
        </DialogHeader>
        <DialogFooter class="flex-row justify-end gap-2">
          <Button variant="outline" @click="deleting = null">取消</Button>
          <Button variant="destructive" :disabled="deleteBusy" @click="confirmDelete">吊销</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>
