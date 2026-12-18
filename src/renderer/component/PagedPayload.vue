<template>
  <section class="component--paged-payload">
    <div
      v-if="pages.length > 1"
      class="pager"
    >
      <span class="label">分段显示</span>
      <button
        class="page-btn"
        aria-label="上一段"
        :disabled="page === 0"
        @click="move(page - 1)"
      >
        <ChevronLeft :size="14" />
      </button>
      <input
        class="number"
        type="number"
        :value="page + 1"
        aria-label="跳转段落"
        min="1"
        :max="pages.length"
        @change="jump"
        @keydown.enter="jump"
      />
      <span>/ {{ pages.length }}</span>
      <button
        class="page-btn"
        aria-label="下一段"
        :disabled="page + 1 === pages.length"
        @click="move(page + 1)"
      >
        <ChevronRight :size="14" />
      </button>
    </div>
    <Payload
      :key="page"
      :text="visible"
      :offset="pages[page]"
      :continuation="!!formatted && page > 0 && text[pages[page] - 1] === '\n'"
    />
  </section>
</template>
<script lang="ts" setup>
/** 只挂载当前片段，完整内容留给复制及视图切换。 */
import { computed, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
import { pageOffsets } from '@/renderer/tool/payload'
import Payload from './Payload.vue'

const { text, formatted } = defineProps<{ text: string; formatted?: boolean }>()
const page = ref(0)
const pages = computed(() => pageOffsets(text))
const visible = computed(() => text.slice(pages.value[page.value], pages.value[page.value + 1]))
watch(
  () => text,
  () => {
    page.value = 0
  }
)
const move = (value: number) => {
  page.value = Math.min(pages.value.length - 1, Math.max(0, value))
}
const jump = (event: Event) => {
  const element = event.target as HTMLInputElement
  if (Number.isInteger(element.valueAsNumber)) move(element.valueAsNumber - 1)
  element.value = String(page.value + 1)
}
</script>
<style lang="less" scoped>
.component--paged-payload {
  .pager {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 6px;
    color: var(--muted);
    font: 12px/20px var(--mono);
  }
  .label {
    margin-right: auto;
    font-family: var(--body);
  }
  .page-btn {
    .icon-btn();
    width: 22px;
    min-height: 22px;
  }
  .number {
    width: 46px;
    text-align: center;
    font: inherit;
    border: var(--border);
    border-radius: 5px;
    color: var(--ink);
    &::-webkit-inner-spin-button {
      appearance: none;
    }
  }
}
</style>
