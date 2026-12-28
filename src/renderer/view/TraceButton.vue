<template>
  <div class="view--trace-button">
    <button
      class="record-btn"
      :class="{ 'is-active': active }"
      :aria-label="active ? '停止录制' : '开始录制'"
      :data-tip="tip"
      :disabled="isPending || (!active && isDisabled)"
      @click="toggle"
    >
      <span class="mark" />
      <span class="label">{{ active ? formatClock(elapsed) : '录制' }}</span>
    </button>
    <button
      class="list-btn"
      aria-label="录制列表"
      data-tip="录制列表"
      @click="open()"
    >
      <History :size="14" />
    </button>
    <TraceDialog
      v-if="isOpen"
      :first="first"
      @close="isOpen = false"
    />
  </div>
</template>
<script lang="ts" setup>
/** 调试浏览器和手机网页共用的录制开关。停止后直接打开刚录好的一份。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { History } from 'lucide-vue-next'
import type { TraceSource } from '@/module/trace'
import { workbench } from '@/renderer/store/workbench'
import { formatClock, hasShots } from '@/renderer/tool/trace'
import TraceDialog from './TraceDialog.vue'

const { source, isDisabled } = defineProps<{ source: TraceSource; isDisabled?: boolean }>()
const { state, run } = workbench
const active = computed(() => state.value?.trace.active ?? null)
const isPending = ref(false)
const isOpen = ref(false)
const first = ref<string>()

const tip = computed(() => {
  if (active.value)
    return (
      '停止录制' +
      (active.value.source === source ? '' : active.value.source === 'phone' ? '手机网页' : '调试浏览器') +
      ' · 已录 ' +
      active.value.counts.steps +
      ' 步、' +
      active.value.counts.requests +
      ' 个请求'
    )
  if (isDisabled) return '先在手机上打开一个可以调试的网页'
  return '录下操作、请求和日志' + (hasShots.value ? '，并截图' : '') + '，交给 Agent 分析'
})

const now = ref(Date.now())
const elapsed = computed(() => (active.value ? now.value - active.value.startedAt : 0))
let timer: ReturnType<typeof setInterval> | undefined
watch(
  () => active.value?.id,
  (id) => {
    clearInterval(timer)
    now.value = Date.now()
    if (id) timer = setInterval(() => (now.value = Date.now()), 500)
  },
  { immediate: true }
)
onBeforeUnmount(() => clearInterval(timer))

const open = (id?: string) => {
  first.value = id
  isOpen.value = true
}
const toggle = async () => {
  if (isPending.value) return
  isPending.value = true
  const id = active.value?.id
  try {
    const isDone = await run({
      kind: 'trace',
      operation: id ? { kind: 'stop' } : { kind: 'start', source, shots: hasShots.value }
    })
    if (id && isDone) open(id)
  } finally {
    isPending.value = false
  }
}
</script>
<style lang="less" scoped>
.view--trace-button {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;

  .record-btn {
    .tool();
    gap: 6px;

    .mark {
      width: 10px;
      height: 10px;
      border: 1.5px solid currentColor;
      border-radius: 50%;
      transition: border-radius var(--speed);
    }

    .label {
      font-variant-numeric: tabular-nums;
    }

    &.is-active {
      color: var(--danger);

      .mark {
        border-radius: 2px;
        background: currentColor;
      }

      @media (hover: hover) {
        &:hover:enabled {
          background: var(--alert);
          color: var(--danger);
        }
      }
    }

    &:disabled {
      opacity: 0.45;
    }
  }

  .list-btn {
    .icon-btn();
  }
}
</style>
