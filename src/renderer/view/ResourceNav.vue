<template>
  <nav
    class="view--resource-nav"
    :class="{ 'is-compact': isCompact }"
    aria-label="资源类型"
  >
    <h2
      v-if="!isCompact"
      class="title"
    >
      资源类型
    </h2>
    <button
      v-for="item in filters"
      :key="item"
      class="filter-btn"
      :class="{ 'is-active': selected === item }"
      :aria-pressed="selected === item"
      :aria-label="item === 'all' ? '全部' : labels[item]"
      @click="selected = item"
    >
      <component
        :is="icons[item]"
        v-if="!isCompact"
        :size="15"
      />
      {{ item === 'all' ? '全部' : labels[item] }}
      <span
        v-if="!isCompact"
        class="count"
      >
        {{ counts[item] ?? 0 }}
      </span>
    </button>
  </nav>
</template>
<script lang="ts" setup>
/** 展开侧栏时显示请求分类和数量，收起后改为搜索框下的一行筛选按钮。 */
import { computed } from 'vue'
import {
  Braces,
  FileCode2,
  FileText,
  Image,
  Layers3,
  MoreHorizontal,
  Paintbrush,
  ArrowLeftRight
} from 'lucide-vue-next'
import { filters, labels, type Filter } from '@/renderer/tool/traffic'
import { workbench } from '@/renderer/store/workbench'

defineProps<{ isCompact: boolean }>()
const selected = defineModel<Filter>({ required: true })
const icons = {
  all: Layers3,
  api: Braces,
  document: FileText,
  script: FileCode2,
  style: Paintbrush,
  image: Image,
  ws: ArrowLeftRight,
  other: MoreHorizontal
}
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
  flex-direction: column;
  gap: 2px;
  margin-top: 24px;

  .title {
    padding: 4px 11px 7px;
    font: 500 12px/1.5 var(--body);
    color: var(--muted);
  }

  .filter-btn {
    .action();
    justify-content: flex-start;
    gap: 11px;
    padding-inline: 11px;
    font-weight: 400;
    color: var(--text);

    &.is-active {
      background: var(--selected);
      font-weight: 500;
      color: var(--ink);
    }

    .count {
      margin-left: auto;
      font-variant-numeric: tabular-nums;
      font-size: 12px;
      color: var(--muted);
    }
  }

  &.is-compact {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 2px;
    padding: 0 11px 10px;
    margin: 0;

    .filter-btn {
      justify-content: center;
      min-height: 26px;
      padding: 3px 9px;
      border-radius: 7px;
      font-size: 12px;
      color: var(--muted);

      &.is-active {
        background: var(--hover);
        color: var(--ink);
      }
    }
  }
}
</style>
