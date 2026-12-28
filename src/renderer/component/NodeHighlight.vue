<template>
  <div
    class="component--node-highlight"
    :style="{
      left: area.left + 'px',
      top: area.top + 'px',
      width: area.width + 'px',
      height: area.height + 'px'
    }"
  >
    <svg
      :viewBox="`0 0 ${area.pageWidth} ${area.pageHeight}`"
      preserveAspectRatio="none"
    >
      <path
        v-for="ring in rings"
        :key="ring.name"
        :class="'is-' + ring.name"
        :d="ring.path"
        fill-rule="evenodd"
      />
    </svg>
    <p
      class="label"
      :style="labelStyle"
    >
      <span class="name">{{ node.name }}</span>
      {{ node.width }} × {{ node.height }}
    </p>
  </div>
</template>
<script lang="ts" setup>
/** 在手机画面上标出一个元素的外边距、边框、内边距和内容，配色与 Chrome 一致。 */
import { computed } from 'vue'
import type { PhoneNode } from '@/module/debug'

const props = defineProps<{
  node: PhoneNode
  /** 画面在预览区里的位置，以及它对应的网页尺寸 */
  area: { left: number; top: number; width: number; height: number; pageWidth: number; pageHeight: number }
}>()

const draw = (quad: number[]) => (quad.length ? `M${quad[0]} ${quad[1]}L${quad.slice(2).join(' ')}Z` : '')

/** 每一层只画自己的部分，中间留空给里面一层。 */
const rings = computed(() => {
  const { margin, border, padding, content } = props.node
  return [
    { name: 'margin', path: draw(margin) + draw(border) },
    { name: 'border', path: draw(border) + draw(padding) },
    { name: 'padding', path: draw(padding) + draw(content) },
    { name: 'content', path: draw(content) }
  ]
})

/** 名称优先放在元素下方，放不下时放到上方，铺满画面时放在里面。 */
const labelStyle = computed(() => {
  const { area, node } = props
  const scale = area.height / area.pageHeight
  const ys = node.border.filter((_, index) => index % 2)
  const xs = node.border.filter((_, index) => !(index % 2))
  const top = Math.min(...ys) * scale
  const bottom = Math.max(...ys) * scale
  const gap = 4
  const height = 24
  const y =
    bottom + gap + height <= area.height ? bottom + gap : top >= height + gap ? top - height - gap : gap
  const x = Math.max(0, Math.min(area.width - 80, (Math.min(...xs) * area.width) / area.pageWidth))
  return { top: y + 'px', left: x + 'px', maxWidth: area.width - x + 'px' }
})
</script>
<style lang="less" scoped>
.component--node-highlight {
  position: absolute;
  overflow: hidden;
  pointer-events: none;

  svg {
    display: block;
    width: 100%;
    height: 100%;
  }

  .is-margin {
    fill: rgb(246 178 107 / 66%);
  }

  .is-border {
    fill: rgb(255 229 153 / 66%);
  }

  .is-padding {
    fill: rgb(147 196 125 / 55%);
  }

  .is-content {
    fill: rgb(111 168 220 / 66%);
  }

  .label {
    position: absolute;
    height: 24px;
    padding: 0 8px;
    border-radius: 4px;
    background: var(--elevated);
    box-shadow: var(--menu-shadow);
    font: 12px/24px var(--mono);
    color: var(--muted);
    .ellipsis();
  }

  .name {
    margin-right: 6px;
    color: var(--ink);
  }
}
</style>
