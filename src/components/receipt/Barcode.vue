<script setup lang="ts">
/** 根据账单编号生成固定条纹，仅用于展示，不支持扫码。 */
import { computed } from 'vue'
import { barsFor } from '@/lib/barcode'

const props = withDefaults(defineProps<{ value: string; height?: number }>(), { height: 30 })

const bars = computed(() => barsFor(props.value))
</script>

<template>
  <div class="flex flex-col items-center" aria-hidden="true">
    <div class="flex items-end gap-[2px]" :style="{ height: `${height}px` }">
      <span
        v-for="(width, index) in bars"
        :key="index"
        class="h-full bg-ink"
        :style="{ width: `${width}px` }"
      ></span>
    </div>
    <span class="num mt-1.5 text-[0.75rem] tracking-[0.2em] text-ink-faint">{{ value }}</span>
  </div>
</template>
