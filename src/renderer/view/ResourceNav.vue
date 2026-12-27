<template>
  <nav
    class="view--resource-nav"
    aria-label="资源类型"
  >
    <button
      v-for="item in filters"
      :key="item"
      class="filter-btn"
      :class="{ 'is-active': selected === item, 'is-zero': item !== 'all' && !(counts[item] ?? 0) }"
      :aria-pressed="selected === item"
      :aria-label="item === 'all' ? '全部' : labels[item]"
      @click="selected = item"
    >
      <span>{{ item === 'all' ? '全部' : labels[item] }}</span>
      <span
        v-if="(counts[item] ?? 0) > 0"
        class="count"
      >
        {{ counts[item] }}
      </span>
    </button>
  </nav>
</template>
<script lang="ts" setup>
/** 固定在搜索栏下方的内联资源类型筛选条，始终处于视线焦点内。 */
import { computed } from 'vue'
import { filters, labels, type Filter } from '@/renderer/tool/traffic'
import { workbench } from '@/renderer/store/workbench'

defineProps<{ isCompact?: boolean }>()
const selected = defineModel<Filter>({ required: true })
const counts = computed(() => {
  const rows = workbench.requests.value
  const result: Partial<Record<Filter, number>> = { all: rows.length }
  for (const { resource } of rows) {
    result[resource] = (result[resource] ?? 0) + 1
  }
  return result
})
</script>
<style lang="less" scoped>
.view--resource-nav {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 2px;
  padding: 0 9px 7px;
  overflow-x: auto;
  scrollbar-width: none;
  user-select: none;

  &::-webkit-scrollbar {
    display: none;
  }

  .filter-btn {
    .action();
    flex-shrink: 0;
    gap: 5px;
    min-height: 26px;
    padding: 2px 8px;
    font: 400 12px/18px var(--body);
    color: var(--muted);

    &.is-zero:not(.is-active) {
      color: var(--subtle);
    }

    &.is-active {
      background: var(--selected);
      font-weight: 600;
      color: var(--ink);
    }

    .count {
      font-weight: 400;
      font-variant-numeric: tabular-nums;
      color: var(--subtle);
    }

    &.is-active .count {
      color: var(--muted);
    }
  }
}
</style>
