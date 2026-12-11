<script setup lang="ts">
/** 金额数字键盘，短按退格删除一位，长按清空。 */
import { Delete } from '@lucide/vue'
import { onBeforeUnmount, ref } from 'vue'

const emit = defineEmits<{
  (e: 'input', value: string): void
}>()

/** 四列：数字三列，右列依次是退格、加、减；末行「=」占两格。 */
const ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
] as const

const OPERATOR_LABELS: Record<'+' | '-', string> = { '+': '加', '-': '减' }

/** 长按 500ms 清空，抬手或取消时清除定时器。 */
const HOLD_MS = 500
let holdTimer: ReturnType<typeof setTimeout> | null = null
let held = false
const clearing = ref(false)

function cancelHold(): void {
  if (holdTimer !== null) {
    clearTimeout(holdTimer)
    holdTimer = null
  }
  clearing.value = false
}

function startHold(): void {
  held = false
  clearing.value = false
  holdTimer = setTimeout(() => {
    held = true
    clearing.value = true
    navigator.vibrate?.(18)
    emit('input', '__clear__')
    holdTimer = null
  }, HOLD_MS)
}

function onBackspace(): void {
  // 长按已经清空了，抬手时不要再删一位
  if (held) {
    held = false
    cancelHold()
    return
  }
  cancelHold()
  emit('input', '__backspace__')
}

/** 删除由 click 触发以支持键盘操作，长按后的 click 不再删除。 */

onBeforeUnmount(cancelHold)
</script>

<template>
  <div class="number-pad touch-pan-x touch-pan-y grid grid-cols-4 border-t border-ink">
    <template v-for="(row, rowIndex) in ROWS" :key="rowIndex">
      <button
        v-for="key in row"
        :key="key"
        type="button"
        class="h-[54px] select-none border-r border-rule-soft bg-paper text-[1.375rem] text-ink transition-colors active:bg-paper-sunk"
        :class="rowIndex > 0 ? 'border-t' : ''"
        @click="emit('input', key)"
      >
        <span class="num">{{ key }}</span>
      </button>

      <button
        v-if="rowIndex === 0"
        type="button"
        class="flex h-[54px] select-none items-center justify-center bg-paper-sunk text-ink transition-colors active:bg-rule-soft"
        :class="clearing ? 'bg-ink text-paper' : ''"
        :aria-label="clearing ? '正在清空' : '退格，长按清空'"
        @pointerdown="startHold"
        @pointerup="cancelHold"
        @click="onBackspace"
        @pointerleave="cancelHold"
        @pointercancel="cancelHold"
        @contextmenu.prevent
      >
        <Delete :size="20" :stroke-width="1.75" aria-hidden="true" />
      </button>

      <button
        v-else
        type="button"
        class="h-[54px] select-none border-t border-rule-soft bg-paper-sunk text-[1.375rem] text-ink transition-colors active:bg-rule-soft"
        :aria-label="OPERATOR_LABELS[rowIndex === 1 ? '+' : '-']"
        @click="emit('input', rowIndex === 1 ? '+' : '-')"
      >
        <span class="num">{{ rowIndex === 1 ? '+' : '−' }}</span>
      </button>
    </template>

    <button
      v-for="key in ['.', '0']"
      :key="key"
      type="button"
      class="h-[54px] select-none border-t border-r border-rule-soft bg-paper text-[1.375rem] text-ink transition-colors active:bg-paper-sunk"
      @click="emit('input', key)"
    >
      <span class="num">{{ key }}</span>
    </button>

    <button
      type="button"
      class="col-span-2 h-[54px] select-none border-t border-rule-soft bg-paper-sunk text-[1.375rem] text-ink transition-colors active:bg-rule-soft"
      aria-label="等于"
      @click="emit('input', '__equals__')"
    >
      <span class="num">=</span>
    </button>
  </div>
</template>
