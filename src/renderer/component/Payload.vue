<template>
  <code
    class="component--payload"
    :class="{ 'is-inline': isInline }"
  >
    <span
      v-for="(part, index) in parts"
      :key="index"
      class="part"
      :data-json-offset="part.offset"
      :class="{
        'is-key': part.type === 'key',
        'is-string': part.type === 'string',
        'is-value': part.type === 'value'
      }"
    >
      {{ part.text }}
    </span>
  </code>
</template>
<script lang="ts" setup>
/** 只通过文本节点着色，永远不执行从调试目标拿到的 HTML。 */
import { computed } from 'vue'
import { limit } from '@/config/limit'

type Token = { text: string; type: string; offset?: number }
const {
  text,
  isInline,
  offset = 0,
  continuation = false
} = defineProps<{ text: string; isInline?: boolean; offset?: number; continuation?: boolean }>()
const parts = computed(() => {
  const raw: Token[] = [{ text, type: 'raw' }]
  if ((!continuation && !/^\s*[\[{]/.test(text)) || text.length > 128 * 1024) return raw

  // 控制渲染节点数，密集数值数组回退到纯文本。
  const items: Token[] = []
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"|[,\s:{}\[\]]+|[^",\s:{}\[\]]+|"/g)) {
    if (items.length >= limit.highlightNodes) return raw
    const token = match[0]
    let type = 'raw'
    if (token.startsWith('"')) {
      type = /^\s*:/.test(text.slice(match.index + token.length, match.index + token.length + 32))
        ? 'key'
        : 'string'
    } else if (/^(true|false|null|-?\d)/.test(token)) {
      type = 'value'
    }
    const previous = items.at(-2)
    const field = previous?.type === 'key' && items.at(-1)?.text.trim() === ':' ? previous : undefined
    items.push({
      text: token,
      type,
      offset: type === 'raw' ? undefined : (field?.offset ?? offset + match.index)
    })
  }
  return items
})
</script>
<style lang="less" scoped>
.component--payload {
  display: block;
  padding: 12px 14px;
  border: var(--hairline);
  max-height: min(58vh, 650px);
  overflow: auto;
  border-radius: 8px;
  background: var(--rail);
  font: 12px/1.65 var(--mono);
  color: var(--text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 2;

  &.is-inline {
    padding: 0;
    border: none;
    border-radius: 0;
    background: transparent;
    max-height: 220px;
  }

  .part {
    &.is-key {
      color: var(--syn-key);
    }

    &.is-string {
      color: var(--syn-string);
    }

    &.is-value {
      color: var(--syn-value);
    }
  }
}
</style>
