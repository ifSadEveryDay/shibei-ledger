<script setup lang="ts">
/** 账目编辑面板，金额、分类、账户与日期分栏显示。 */
import { ChevronRight, Trash2 } from '@lucide/vue'
import { computed, nextTick, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import AccountPicker from '@/components/AccountPicker.vue'
import CategoryPicker from '@/components/CategoryPicker.vue'
import DateField from '@/components/DateField.vue'
import NumberPad from '@/components/NumberPad.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/lib/api'
import { online } from '@/lib/offline'
import { vAmountChange } from '@/lib/motion'
import { toDateKey } from '@/lib/date'
import { appendKey, collapse, evaluateCents, hasOperator } from '@/lib/amount-expression'
import { centsToInputValue, formatYuan, parseYuanToCents } from '@/lib/money'
import { planRefund } from '@/lib/refund'
import { queries } from '@/lib/queries'
import { useTxnSheet } from '@/composables/useTxnSheet'
import { useLedgerStore } from '@/stores/ledger'
import type { TransactionKind } from '@shared/domain'

const { open, editing } = useTxnSheet()
const ledger = useLedgerStore()

const kind = ref<TransactionKind>('expense')
const amountInput = ref('')
const categoryId = ref<string | null>(null)
const accountId = ref<string | null>(null)
const toAccountId = ref<string | null>(null)
const occurredOn = ref(toDateKey(new Date()))
const note = ref('')
/** 已选标签与正在输入的标签 */
const tags = ref<string[]>([])
const tagInput = ref('')
const MAX_TAGS = 10

const saving = ref(false)
const confirmingDelete = ref(false)
const blockedDialogOpen = ref(false)
const refundOpen = ref(false)
const refundInput = ref('')

/** 一句话记账输入与解析中状态 */
const quickText = ref('')
const quickParsing = ref(false)

const categoryPickerOpen = ref(false)
const accountPickerOpen = ref(false)
const transferPickerOpen = ref(false)

const KINDS: { value: TransactionKind; label: string }[] = [
  { value: 'expense', label: '支出' },
  { value: 'income', label: '收入' },
  { value: 'transfer', label: '转账' },
]

/** 缓存上次使用的账户；账户不可用时回退到首个可选账户。 */
const LAST_ACCOUNT_KEY = 'shibei:last-account'

function readLastAccountId(): string | null {
  try {
    const stored = localStorage.getItem(LAST_ACCOUNT_KEY)
    if (stored === null) return null
    return ledger.activeAccounts.some((account) => account.id === stored) ? stored : null
  } catch {
    // 存储不可用时不影响记账。
    return null
  }
}

function rememberAccountId(id: string): void {
  try {
    localStorage.setItem(LAST_ACCOUNT_KEY, id)
  } catch {
    /* 同上 */
  }
}

// 打开时初始化

watch(open, (isOpen) => {
  // 子面板是平级节点，关闭主面板时须同步关闭，避免残留。
  if (!isOpen) {
    categoryPickerOpen.value = false
    accountPickerOpen.value = false
    transferPickerOpen.value = false
    confirmingDelete.value = false
    blockedDialogOpen.value = false
    refundOpen.value = false
    return
  }

  if (editing.value) {
    const txn = editing.value
    kind.value = txn.kind
    amountInput.value = centsToInputValue(txn.amountCents)
    categoryId.value = txn.categoryId
    accountId.value = txn.accountId
    toAccountId.value = txn.toAccountId
    occurredOn.value = txn.occurredOn
    note.value = txn.note
    tags.value = [...(txn.tags ?? [])]
    tagInput.value = ''
    void ledger.ensure()
    return
  }

  quickText.value = ''
  kind.value = 'expense'
  amountInput.value = ''
  categoryId.value = null
  toAccountId.value = null
  occurredOn.value = toDateKey(new Date())
  note.value = ''
  tags.value = []
  tagInput.value = ''

  // 先取一次。数据已经加载好时它就是同步可用的，界面不会闪一下「未选择」。
  accountId.value = readLastAccountId() ?? ledger.activeAccounts[0]?.id ?? null

  // 账户加载后仅补齐未选择的默认值，不覆盖用户选择。
  void ledger.ensure().then(() => {
    if (open.value && accountId.value === null) {
      accountId.value = readLastAccountId() ?? ledger.activeAccounts[0]?.id ?? null
    }
  })
})

/** 支出与收入切换时清空不匹配的分类；转账提交时不携带分类。 */
watch(kind, (next, previous) => {
  const isCategoryKind = (value: TransactionKind) => value !== 'transfer'
  if (isCategoryKind(next) && isCategoryKind(previous) && next !== previous) {
    categoryId.value = null
  }
})

/** 一句话记账：只解析不入账，用结果回填表单，由用户确认后保存。 */
async function parseQuickText(): Promise<void> {
  const text = quickText.value.trim()
  if (!text || quickParsing.value) return
  quickParsing.value = true
  try {
    const { parsed } = await queries.quickAdd(text, true)
    kind.value = parsed.kind
    // 等 kind 的 watch 执行完再填分类，避免被切换类型时清空。
    await nextTick()
    amountInput.value = centsToInputValue(parsed.amountCents)
    categoryId.value = parsed.kind === 'transfer' ? null : parsed.categoryId
    if (parsed.accountId) accountId.value = parsed.accountId
    toAccountId.value = parsed.toAccountId
    occurredOn.value = parsed.occurredOn
    note.value = parsed.note
    quickText.value = ''
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '识别失败，请稍后重试。')
  } finally {
    quickParsing.value = false
  }
}

/** 回车添加标签：去掉空白与开头的 #，重复或超出上限时忽略。 */
function addTag(): void {
  const tag = tagInput.value.trim().replace(/^#+/, '').slice(0, 20)
  tagInput.value = ''
  if (!tag || tags.value.includes(tag) || tags.value.length >= MAX_TAGS) return
  tags.value.push(tag)
}

function removeTag(tag: string): void {
  tags.value = tags.value.filter((item) => item !== tag)
}

// 金额

function onPadInput(value: string): void {
  if (value === '__clear__') {
    amountInput.value = ''
    return
  }
  if (value === '__backspace__') {
    amountInput.value = amountInput.value.slice(0, -1)
    return
  }
  if (value === '__equals__') {
    amountInput.value = collapse(amountInput.value)
    return
  }

  amountInput.value = appendKey(amountInput.value, value)
}

/** 金额输入可以是加减算式，保存时按结果记账；结果不为正时不能保存。 */
const amountCents = computed(() => evaluateCents(amountInput.value) ?? 0)
const isExpression = computed(() => hasOperator(amountInput.value))
const amountDisplay = computed(() => (amountInput.value === '' ? '0.00' : amountInput.value.replaceAll('-', '−')))
const amountEmpty = computed(() => amountInput.value === '' || amountCents.value === 0)
const expressionResult = computed(() =>
  isExpression.value ? `= ${amountCents.value < 0 ? '−' : ''}${formatYuan(amountCents.value)}` : null)

// 分类显示

const selectedCategory = computed(() =>
  categoryId.value === null ? null : (ledger.categoryById.get(categoryId.value) ?? null),
)

const categoryPath = computed(() => {
  const category = selectedCategory.value
  if (!category) return null
  if (category.parentId === null) return category.name
  const parent = ledger.categoryById.get(category.parentId)
  return parent ? `${parent.name} › ${category.name}` : category.name
})

// 账户显示

const accountName = computed(() =>
  accountId.value === null ? null : (ledger.accountById.get(accountId.value)?.name ?? null),
)

const toAccountName = computed(() =>
  toAccountId.value === null ? null : (ledger.accountById.get(toAccountId.value)?.name ?? null),
)

function onTransferOutPicked(id: string): void {
  accountId.value = id
  // 转出改成转入账户时，把转入清掉而不是让它变成一个相等的非法值
  if (toAccountId.value === id) toAccountId.value = null
}

function onTransferInPicked(id: string): void {
  toAccountId.value = id
  if (accountId.value === id) accountId.value = null
}

// 可提交性

/** 支出与收入须选择分类，确保统计与预算归属明确。 */
const canSave = computed(() => {
  if (amountCents.value <= 0) return false
  if (kind.value === 'transfer') {
    return (
      accountId.value !== null && toAccountId.value !== null && accountId.value !== toAccountId.value
    )
  }
  return categoryId.value !== null
})

/** 提交被拦下的原因，改由弹窗说明。 */
const blockedReason = computed(() => {
  if (isExpression.value && amountCents.value <= 0) return '算式结果需要大于 0。'
  if (kind.value === 'transfer') {
    if (!toAccountName.value) return '转账需要选择转入账户。'
    if (accountId.value === toAccountId.value) return '转出与转入不能是同一个账户。'
  }
  return null
})

/** 有原因可说明时按钮保持可点，点击后弹窗说明。 */
const saveDisabled = computed(
  () => saving.value || (!canSave.value && blockedReason.value === null),
)

// 提交

async function save(): Promise<void> {
  if (saving.value) return
  if (!canSave.value) {
    if (blockedReason.value !== null) blockedDialogOpen.value = true
    return
  }
  saving.value = true

  const payload = {
    kind: kind.value,
    amountCents: amountCents.value,
    occurredOn: occurredOn.value,
    categoryId: kind.value === 'transfer' ? null : categoryId.value,
    accountId: accountId.value,
    toAccountId: kind.value === 'transfer' ? toAccountId.value : null,
    note: note.value.trim(),
    tags: tags.value,
  }

  try {
    if (editing.value) {
      // 编辑不允许更改类型，服务端 PATCH 同样限制。
      await queries.updateTransaction(editing.value.id, {
        amountCents: payload.amountCents,
        occurredOn: payload.occurredOn,
        categoryId: payload.categoryId,
        accountId: payload.accountId,
        toAccountId: payload.toAccountId,
        note: payload.note,
        tags: payload.tags,
      })
      toast.success(online.value ? '已修改' : '已修改，联网后同步')
    } else {
      await queries.createTransaction(payload)
      toast.success(online.value ? '已记下' : '已记下，联网后同步')
    }

    ledger.touch()
    if (accountId.value !== null) rememberAccountId(accountId.value)
    open.value = false
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '保存失败，请稍后重试。')
  } finally {
    saving.value = false
  }
}

// 退款：按已保存的原支出冲抵，面板里未保存的改动不参与计算。

const refundCents = computed(() => parseYuanToCents(refundInput.value))
const refundError = computed(() => {
  const original = editing.value
  const cents = refundCents.value
  if (!original || refundInput.value.trim() === '') return null
  if (cents === null || cents <= 0) return '请输入有效的退款金额。'
  if (cents > original.amountCents) return '退款金额不能超过原支出。'
  return null
})
const refundIsFull = computed(() => refundCents.value !== null && refundCents.value === editing.value?.amountCents)

function openRefund(): void {
  if (!editing.value) return
  refundInput.value = centsToInputValue(editing.value.amountCents)
  refundOpen.value = true
}

async function applyRefund(): Promise<void> {
  const original = editing.value
  const cents = refundCents.value
  if (!original || cents === null || refundError.value !== null || saving.value) return
  saving.value = true
  try {
    const plan = planRefund(original, cents)
    if (plan.action === 'delete') {
      await queries.deleteTransaction(original.id)
      toast.success(online.value ? '已全额退款，原支出已删除' : '已全额退款，联网后同步')
    } else {
      await queries.updateTransaction(original.id, { amountCents: plan.amountCents, note: plan.note })
      toast.success(online.value ? '已冲抵退款' : '已冲抵退款，联网后同步')
    }
    ledger.touch()
    refundOpen.value = false
    open.value = false
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '退款记录失败，请稍后重试。')
  } finally {
    saving.value = false
  }
}

async function remove(): Promise<void> {
  if (!editing.value) return
  saving.value = true
  try {
    await queries.deleteTransaction(editing.value.id)
    toast.success('已删除')
    ledger.touch()
    confirmingDelete.value = false
    open.value = false
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '删除失败，请稍后重试。')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Sheet :open="open" @update:open="open = $event">
    <SheetContent
      side="bottom"
      class="flex flex-col gap-0 p-0 pb-[env(safe-area-inset-bottom)]"
    >
      <SheetHeader class="px-5 pt-4 pb-0 pr-14 text-left">
        <SheetTitle class="sr-only">{{ editing ? '修改这笔' : '记一笔' }}</SheetTitle>
        <SheetDescription class="sr-only">填写金额与分类，然后保存到账簿</SheetDescription>

        <SegmentedControl v-if="!editing" v-model="kind" :options="KINDS" label="记账类型" id-prefix="txn" />

        <p v-else class="pb-2 font-mono text-[0.875rem] tracking-wide text-ink">
          修改{{ KINDS.find((k) => k.value === kind)?.label }}
          <span class="ml-2 text-[0.75rem] tracking-normal text-ink-faint">不可改类型</span>
        </p>
      </SheetHeader>

      <!-- 一句话记账：仅新建时显示，解析后回填下方表单。 -->
      <div v-if="!editing" class="flex items-center gap-2 border-b border-rule-soft px-5">
        <input
          v-model="quickText"
          type="text"
          maxlength="200"
          placeholder="一句话记账，如「午饭 25 微信」"
          aria-label="一句话记账"
          :disabled="quickParsing || !online"
          class="min-w-0 flex-1 bg-transparent py-2.5 text-[0.9375rem] text-ink placeholder:text-ink-faint focus-visible:outline-none disabled:opacity-60"
          @keydown.enter.prevent="parseQuickText"
        />
        <Button
          variant="ghost"
          size="sm"
          class="shrink-0 cursor-pointer text-ink"
          :disabled="quickParsing || !online || quickText.trim() === ''"
          @click="parseQuickText"
        >
          {{ quickParsing ? '识别中' : '识别' }}
        </Button>
      </div>

      <!-- 分录行：事由在左，金额在右-->
      <div class="px-5 pt-1">
        <div class="flex items-baseline justify-between gap-4">
          <!-- 支出 / 收入：选分类 -->
          <button
            v-if="kind !== 'transfer'"
            type="button"
            class="flex min-w-0 items-baseline gap-1 pb-1.5 text-left"
            @click="categoryPickerOpen = true"
          >
            <span
              class="truncate text-[1rem]"
              :class="categoryPath ? 'text-ink' : 'text-ink-faint'"
            >
              {{ categoryPath ?? '选择分类' }}
            </span>
            <ChevronRight
              :size="14"
              :stroke-width="2"
              class="shrink-0 text-ink-faint"
              aria-hidden="true"
            />
          </button>

          <!-- 转账：上方选转入，下方仅保留转出与日期，与收支共用相同版面。 -->
          <button
            v-else
            type="button"
            class="flex min-w-0 items-baseline gap-1 pb-1.5 text-left"
            :aria-label="`转入账户：${toAccountName ?? '未选择'}`"
            @click="transferPickerOpen = true"
          >
            <span class="truncate text-[1rem]" :class="toAccountName ? 'text-ink' : 'text-ink-faint'">
              {{ toAccountName ?? '选择转入账户' }}
            </span>
            <ChevronRight
              :size="14"
              :stroke-width="2"
              class="shrink-0 text-ink-faint"
              aria-hidden="true"
            />
          </button>

          <!-- 固定 2rem 高，算式变长缩小字号时面板高度不跳。 -->
          <span class="flex h-8 min-w-0 shrink-0 items-end gap-2">
            <span v-if="expressionResult" class="num pb-0.5 text-[0.875rem] leading-none text-ink-faint" aria-hidden="true">
              {{ expressionResult }}
            </span>
            <span
              v-amount-change="amountDisplay"
              class="num shrink-0 leading-none font-medium tracking-tight"
              :class="[
                amountEmpty ? 'text-ink-faint' : 'text-ink',
                amountDisplay.length > 9 ? 'text-[1.375rem]' : 'text-[2rem]',
              ]"
              aria-live="polite"
              :aria-label="isExpression ? `算式 ${amountDisplay}，结果 ${formatYuan(amountCents)} 元` : `金额 ${amountDisplay} 元`"
            >
              {{ amountDisplay }}
            </span>
          </span>
        </div>

        <div class="perf mt-3"></div>

        <input
          v-model="note"
          type="text"
          maxlength="60"
          placeholder="备注"
          aria-label="备注"
          class="w-full bg-transparent py-2.5 text-base text-ink placeholder:text-ink-faint focus-visible:shadow-[inset_0_-2px_0_var(--ink)] focus-visible:outline-none"
          @keydown.enter="save"
        />

        <!-- 标签：回车添加，点击已有标签移除。 -->
        <div class="flex flex-wrap items-center gap-1.5 pb-2">
          <button
            v-for="tag in tags"
            :key="tag"
            type="button"
            class="cursor-pointer rounded-sm border border-rule-soft px-1.5 py-0.5 text-[0.75rem] leading-none text-ink-soft transition-colors hover:border-ink hover:text-ink"
            :aria-label="`移除标签 ${tag}`"
            @click="removeTag(tag)"
          >
            #{{ tag }} ×
          </button>
          <input
            v-if="tags.length < MAX_TAGS"
            v-model="tagInput"
            type="text"
            maxlength="20"
            placeholder="添加标签，回车确认"
            aria-label="添加标签"
            class="min-w-24 flex-1 bg-transparent py-1 text-[0.8125rem] text-ink placeholder:text-ink-faint focus-visible:outline-none"
            @keydown.enter.prevent="addTag"
          />
        </div>
      </div>

      <!-- 字段：标签在上、值在下-->
      <div class="grid grid-cols-2 border-t border-rule-soft">
        <button
          type="button"
          class="border-r border-rule-soft px-5 py-2.5 text-left transition-colors active:bg-paper-sunk"
          @click="accountPickerOpen = true"
        >
          <span class="receipt-label block">
            {{ kind === 'transfer' ? '转出' : '账户' }}
          </span>
          <span
            class="mt-1 block truncate text-[0.9375rem] leading-snug"
            :class="accountName ? 'text-ink' : 'text-ink-faint'"
          >
            {{ accountName ?? '未选择' }}
          </span>
        </button>

        <div class="px-5 py-2.5">
          <span class="receipt-label block">日期</span>
          <div class="mt-1">
            <DateField v-model="occurredOn" />
          </div>
        </div>
      </div>

      <!-- 收银机键盘-->
      <NumberPad @input="onPadInput" />

      <!-- 提交：黑块白字-->
      <div class="flex items-center gap-2 border-t border-ink px-5 py-3">
        <Button
          v-if="editing"
          variant="ghost"
          size="icon"
          class="shrink-0 text-ink"
          aria-label="删除这一笔"
          @click="confirmingDelete = true"
        >
          <Trash2 :size="18" :stroke-width="1.75" aria-hidden="true" />
        </Button>

        <Button
          v-if="editing && editing.kind === 'expense'"
          variant="outline"
          size="lg"
          class="shrink-0"
          @click="openRefund"
        >
          退款
        </Button>

        <Button class="flex-1" size="lg" :disabled="saveDisabled" @click="save">
          {{ saving ? '正在保存' : editing ? '保存修改' : '记下这笔' }}
        </Button>
      </div>
    </SheetContent>
  </Sheet>

  <CategoryPicker
    v-model:open="categoryPickerOpen"
    :kind="kind === 'income' ? 'income' : 'expense'"
    :selected-id="categoryId"
    @select="categoryId = $event"
  />

  <AccountPicker
    v-model:open="accountPickerOpen"
    :title="kind === 'transfer' ? '选择转出账户' : '选择账户'"
    :selected-id="accountId"
    :exclude-id="kind === 'transfer' ? toAccountId : null"
    @select="kind === 'transfer' ? onTransferOutPicked($event) : (accountId = $event)"
  />

  <AccountPicker
    v-model:open="transferPickerOpen"
    title="选择转入账户"
    :selected-id="toAccountId"
    :exclude-id="accountId"
    @select="onTransferInPicked"
  />

  <Dialog v-model:open="confirmingDelete">
    <DialogContent class="max-w-[20rem]">
      <DialogHeader>
        <DialogTitle class="font-mono font-medium">删除这一笔？</DialogTitle>
        <DialogDescription class="text-[0.875rem] leading-relaxed text-ink-soft">
          删除后不可恢复，相关账户的余额会随之调整。
        </DialogDescription>
      </DialogHeader>
      <DialogFooter class="flex-row justify-end gap-2">
        <Button variant="outline" @click="confirmingDelete = false">取消</Button>
        <Button variant="destructive" :disabled="saving" @click="remove">删除</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <Dialog v-model:open="refundOpen">
    <DialogContent class="max-w-[20rem]">
      <DialogHeader>
        <DialogTitle class="font-mono font-medium">记一笔退款</DialogTitle>
        <DialogDescription class="text-[0.875rem] leading-relaxed text-ink-soft">
          退款会冲抵这笔支出：部分退款改为实付金额并在备注中注明，全额退款删除这笔支出。
        </DialogDescription>
      </DialogHeader>
      <label class="block">
        <span class="receipt-label block">退款金额（原支出 {{ formatYuan(editing?.amountCents ?? 0) }}）</span>
        <input
          v-model="refundInput"
          type="text"
          inputmode="decimal"
          aria-label="退款金额"
          class="num mt-1.5 w-full border-b border-ink bg-transparent py-1.5 text-[1.25rem] text-ink focus-visible:outline-none"
          @keydown.enter="applyRefund"
        />
      </label>
      <p v-if="refundError" class="alert text-[0.8125rem]">{{ refundError }}</p>
      <p v-else-if="refundIsFull" class="machine">全额退款，原支出将被删除。</p>
      <DialogFooter class="flex-row justify-end gap-2">
        <Button variant="outline" @click="refundOpen = false">取消</Button>
        <Button :disabled="saving || refundCents === null || refundError !== null" @click="applyRefund">
          {{ refundIsFull ? '删除支出' : '冲抵' }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <Dialog v-model:open="blockedDialogOpen">
    <DialogContent class="max-w-[20rem]">
      <DialogHeader>
        <DialogTitle class="font-mono font-medium">还不能保存</DialogTitle>
        <DialogDescription class="text-[0.875rem] leading-relaxed text-ink-soft">
          {{ blockedReason }}
        </DialogDescription>
      </DialogHeader>
      <DialogFooter class="flex-row justify-end">
        <Button @click="blockedDialogOpen = false">知道了</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
