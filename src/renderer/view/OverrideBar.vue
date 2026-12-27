<template>
  <section
    v-if="overrides.length"
    class="view--override-bar"
    :class="{ 'is-compact': isCompact }"
    aria-label="临时规则"
  >
    <button
      v-if="isCompact"
      ref="overrideBtn"
      class="override-btn"
      aria-label="临时规则"
      aria-haspopup="menu"
      :data-tip="overrideTip"
      @click="overrideMenu"
    >
      <Timer :size="17" />
    </button>
    <div
      v-else
      class="override"
      role="status"
      :data-tip="overrideTip"
    >
      <Timer :size="14" />
      <span class="override-text">临时规则 {{ overrides.length }} 段</span>
      <button
        class="clear-btn"
        aria-label="撤销全部临时规则"
        :disabled="isBusy"
        @click="clear"
      >
        撤销
      </button>
    </div>
  </section>
</template>
<script lang="ts" setup>
/** 生效中的临时规则。环境里的规则只在规则页展示和开关。 */
import { computed, ref } from 'vue'
import { Timer, Undo2 } from 'lucide-vue-next'
import { workbench } from '@/renderer/store/workbench'
import { openDropdown } from '@/renderer/tool/menu'

const { isCompact } = defineProps<{ isCompact: boolean }>()
const { state, run, isBusy } = workbench

// 临时规则会盖过环境里的规则，每个页面都要能看到并撤销。
const overrides = computed(() => state.value?.overrides ?? [])
const overrideBtn = ref<HTMLElement>()
const until = (at: number) =>
  new Date(at).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' }) + ' 到期'
const overrideTip = computed(() =>
  [
    '临时规则优先于当前环境，到期自动撤销',
    ...overrides.value.map((item) => item.label + ' · ' + until(item.expiresAt))
  ].join('\n')
)
const clear = () => run({ kind: 'clearOverrides' })
const overrideMenu = () => {
  if (!overrideBtn.value) return
  openDropdown(
    overrideBtn.value,
    '临时规则',
    [[{ label: '撤销 ' + overrides.value.length + ' 段临时规则', icon: Undo2, run: clear }]],
    'right'
  )
}
</script>
<style lang="less" scoped>
.view--override-bar {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  padding-top: 8px;
  margin-top: 8px;
  border-top: var(--hairline);

  .override {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 7px;
    min-height: 32px;
    padding: 0 4px 0 9px;
    margin: 2px 0;
    border-radius: 6px;
    background: var(--warning-soft);
    font-size: 12px;
    color: var(--warning);
  }

  .override-text {
    .ellipsis();
    flex: 1;
  }

  .clear-btn {
    .action();
    min-height: 24px;
    padding: 1px 7px;
    font-size: 12px;
    color: inherit;
  }

  &.is-compact {
    .override-btn {
      .icon-btn();
      width: 100%;
      min-height: 34px;
      color: var(--warning);
    }

    @media (max-height: 640px) {
      padding-top: 4px;
      margin-top: 4px;

      .override-btn {
        min-height: 28px;
      }
    }
  }
}
</style>
