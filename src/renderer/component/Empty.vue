<template>
  <div
    class="component--empty"
    :class="{ 'is-small': isSmall }"
    role="img"
    :aria-label="label"
  >
    <SearchX
      v-if="isFiltered"
      class="icon"
    />
    <Inbox
      v-else
      class="icon"
    />
  </div>
</template>
<script lang="ts" setup>
/** 区分暂无数据和筛选无结果，保留读屏可识别的状态。 */
import { Inbox, SearchX } from 'lucide-vue-next'

defineProps<{ label: string; isFiltered?: boolean; isSmall?: boolean }>()
</script>
<style lang="less" scoped>
.component--empty {
  display: grid;
  place-items: center;
  flex: 1;
  min-height: 96px;
  color: var(--subtle);
  opacity: 0.65;
  user-select: none;

  &.is-small {
    min-height: 62px;

    .icon {
      width: 27px;
      height: 27px;
      stroke-width: 1.45;
    }
  }

  .icon {
    width: 52px;
    height: 52px;
    stroke-width: 1.25;
  }
}
</style>
