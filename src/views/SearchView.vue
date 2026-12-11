<script setup lang="ts">
/** 流水搜索：关键词、类型、分类与时间范围筛选，条件同步到地址栏，返回时保留。 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Search, X } from '@lucide/vue'
import CategoryPicker from '@/components/CategoryPicker.vue'
import DayReceipt from '@/components/DayReceipt.vue'
import ReceiptPaper from '@/components/receipt/ReceiptPaper.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import { Button } from '@/components/ui/button'
import { openTxnSheetForEdit } from '@/composables/useTxnSheet'
import { useResource } from '@/composables/useResource'
import { monthPeriodLabel, toDateKey, toMonthKey } from '@/lib/date'
import { formatYuan } from '@/lib/money'
import { queries } from '@/lib/queries'
import { useLedgerStore } from '@/stores/ledger'
import { addMonths, monthRange } from '@shared/period'
import { hasSearchFilter, type TransactionSearch } from '@shared/search'
import { TRANSACTION_KINDS, type TransactionKind } from '@shared/domain'

type KindOption = TransactionKind | 'all'
type RangeOption = 'month' | 'quarter' | 'year' | 'all'

const LIMIT = 1000
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const route = useRoute()
const router = useRouter()
const ledger = useLedgerStore()

function single(value: unknown): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value
  return typeof raw === 'string' && raw !== '' ? raw : undefined
}

const initialMonth = single(route.query.month)
const initialKind = single(route.query.kind)
const initialRange = single(route.query.range)
const initialCategory = single(route.query.categoryId)

const keyword = ref(single(route.query.q) ?? '')
const appliedKeyword = ref(keyword.value)
const kind = ref<KindOption>(
  initialKind && (TRANSACTION_KINDS as readonly string[]).includes(initialKind) ? (initialKind as TransactionKind) : 'all',
)
const range = ref<RangeOption>(
  initialRange === 'month' || initialRange === 'quarter' || initialRange === 'year' || initialRange === 'all'
    ? initialRange
    : initialMonth ? 'month' : 'quarter',
)
const month = ref(initialMonth && MONTH_RE.test(initialMonth) ? initialMonth : toMonthKey(new Date()))
const categoryId = ref<string | null>(initialCategory && UUID_RE.test(initialCategory) ? initialCategory : null)
const pickerOpen = ref(false)

const KINDS: { value: KindOption; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'expense', label: '支出' },
  { value: 'income', label: '收入' },
  { value: 'transfer', label: '转账' },
]

const ranges = computed<{ value: RangeOption; label: string }[]>(() => [
  { value: 'month', label: `${Number(month.value.slice(5, 7))} 月` },
  { value: 'quarter', label: '近 3 月' },
  { value: 'year', label: '今年' },
  { value: 'all', label: '全部' },
])

const period = computed(() => {
  const current = toMonthKey(new Date())
  switch (range.value) {
    case 'month':
      return monthRange(month.value)
    case 'quarter':
      return { from: monthRange(addMonths(current, -2)).from, to: monthRange(current).to }
    case 'year': {
      const year = current.slice(0, 4)
      return { from: `${year}-01-01`, to: `${year}-12-31` }
    }
    default:
      return { from: '1970-01-01', to: '9999-12-31' }
  }
})

const rangeLabel = computed(() => {
  switch (range.value) {
    case 'month': return monthPeriodLabel(month.value)
    case 'quarter': return '近 3 个月'
    case 'year': return `${toDateKey(new Date()).slice(0, 4)} 年`
    default: return '全部时间'
  }
})

/** 分类只属于收支，切到转账时清掉。 */
watch(kind, (next) => {
  if (next === 'transfer') categoryId.value = null
  const category = categoryId.value ? ledger.categoryById.get(categoryId.value) : null
  if (category && next !== 'all' && category.kind !== next) categoryId.value = null
})

const categoryLabel = computed(() => {
  if (categoryId.value === null) return null
  const category = ledger.categoryById.get(categoryId.value)
  if (!category) return '已选分类'
  const parent = category.parentId ? ledger.categoryById.get(category.parentId) : null
  return parent ? `${parent.name} › ${category.name}` : category.name
})

const pickerKind = computed<'expense' | 'income'>(() => (kind.value === 'income' ? 'income' : 'expense'))

const search = computed<TransactionSearch>(() => {
  const value: TransactionSearch = {}
  if (appliedKeyword.value.trim() !== '') value.q = appliedKeyword.value.trim()
  if (kind.value !== 'all') value.kind = kind.value
  if (categoryId.value !== null) value.categoryId = categoryId.value
  return value
})

const active = computed(() => hasSearchFilter(search.value))

/** 结果与条件绑定，条件变化后不展示上一组结果。 */
const key = computed(() => JSON.stringify([search.value, period.value]))

const page = useResource(async () => {
  const requestKey = key.value
  const list = await queries.transactions({ ...search.value, ...period.value, limit: LIMIT })
  return { key: requestKey, list }
})
const current = computed(() => (page.data.value?.key === key.value ? page.data.value.list : null))

const totals = computed(() => {
  const list = current.value
  if (!list) return null
  return list.totals
})

let debounce: ReturnType<typeof setTimeout> | null = null
watch(keyword, (value) => {
  if (debounce !== null) clearTimeout(debounce)
  debounce = setTimeout(() => {
    appliedKeyword.value = value
    debounce = null
  }, 250)
})

function submitKeyword(): void {
  if (debounce !== null) clearTimeout(debounce)
  debounce = null
  appliedKeyword.value = keyword.value
}

function clearKeyword(): void {
  keyword.value = ''
  submitKeyword()
}

/** 条件写回地址栏，返回本页时还原。 */
watch([search, range, month], () => {
  const query: Record<string, string> = {}
  if (search.value.q) query.q = search.value.q
  if (search.value.kind) query.kind = search.value.kind
  if (search.value.categoryId) query.categoryId = search.value.categoryId
  query.range = range.value
  if (range.value === 'month') query.month = month.value
  void router.replace({ query })
})

watch(key, () => {
  if (active.value) void page.load()
})
watch(() => ledger.revision, () => {
  if (active.value) void page.load()
})

onMounted(() => {
  void ledger.ensure()
  if (active.value) void page.load()
})
</script>

<template>
  <div class="px-3 pt-4 pb-6">
    <header class="mb-3 px-2">
      <h1 class="font-mono text-[0.9375rem] leading-none font-medium tracking-[0.06em] text-ink">
        搜索
      </h1>
    </header>

    <ReceiptPaper>
      <form class="flex items-center gap-2 border-b border-ink pb-1.5" role="search" @submit.prevent="submitKeyword">
        <Search :size="16" :stroke-width="1.9" class="shrink-0 text-ink-soft" aria-hidden="true" />
        <input
          v-model="keyword"
          type="search"
          maxlength="60"
          enterkeyhint="search"
          placeholder="备注、分类、账户或金额"
          aria-label="搜索关键词"
          class="min-w-0 flex-1 bg-transparent py-1.5 text-base text-ink placeholder:text-ink-faint focus-visible:outline-none"
        />
        <button
          v-if="keyword !== ''"
          type="button"
          class="flex size-7 shrink-0 items-center justify-center text-ink-soft"
          aria-label="清空关键词"
          @click="clearKeyword"
        >
          <X :size="15" aria-hidden="true" />
        </button>
      </form>

      <div class="mt-3 flex flex-col gap-2.5">
        <SegmentedControl v-model="kind" :options="KINDS" label="记账类型" id-prefix="search-kind" />
        <SegmentedControl v-model="range" :options="ranges" label="时间范围" id-prefix="search-range" />

        <div v-if="kind !== 'transfer'" class="flex items-center gap-2">
          <button
            type="button"
            class="machine underline decoration-rule decoration-1 underline-offset-2"
            @click="pickerOpen = true"
          >
            {{ categoryLabel ? `分类：${categoryLabel}` : '按分类筛选' }}
          </button>
          <button
            v-if="categoryId !== null"
            type="button"
            class="flex size-6 items-center justify-center text-ink-soft"
            aria-label="清除分类"
            @click="categoryId = null"
          >
            <X :size="13" aria-hidden="true" />
          </button>
        </div>
      </div>
    </ReceiptPaper>

    <p v-if="!active" class="machine px-2 pt-5 leading-relaxed">
      输入关键词，或选择类型与分类开始搜索。输入数字时同时按金额匹配。
    </p>

    <template v-else>
      <ReceiptPaper v-if="page.error.value" class="mt-6">
        <p class="alert text-[0.875rem] leading-relaxed">{{ page.error.value }}</p>
        <Button variant="outline" size="sm" class="mt-3" @click="page.load()">重试</Button>
      </ReceiptPaper>

      <p v-else-if="current === null" class="machine px-2 pt-5">正在搜索…</p>

      <template v-else>
        <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-2 pt-5" aria-live="polite">
          <p class="num text-[0.9375rem] font-medium text-ink">{{ rangeLabel }} · {{ current.totalCount }} 笔</p>
          <p v-if="totals && current.totalCount > 0" class="machine">
            支出 {{ formatYuan(totals.expenseCents) }} · 收入 {{ formatYuan(totals.incomeCents) }}
          </p>
        </div>
        <p v-if="current.hasMore" class="machine px-2 pt-1.5 leading-relaxed">
          仅显示最近 {{ LIMIT }} 笔，合计只含已显示部分，可缩小范围查看
        </p>

        <p v-if="current.totalCount === 0" class="px-2 pt-4 text-[0.875rem] text-ink-soft">没有匹配的账目</p>

        <div v-else class="mt-5 space-y-6">
          <DayReceipt
            v-for="group in current.days"
            :key="group.date"
            :group="group"
            @pick="openTxnSheetForEdit"
          />
        </div>
      </template>
    </template>

    <CategoryPicker
      v-model:open="pickerOpen"
      :kind="pickerKind"
      :selected-id="categoryId"
      @select="categoryId = $event"
    />
  </div>
</template>
