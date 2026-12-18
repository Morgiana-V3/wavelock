<template>
  <dl class="component--field-list">
    <template
      v-for="(entry, index) in entries"
      :key="index"
    >
      <dt
        class="key"
        @contextmenu="fieldMenu($event, entry, true)"
      >
        {{ entry.key || '—' }}
      </dt>
      <dd
        class="value"
        @contextmenu="fieldMenu($event, entry, false)"
      >
        <Payload
          v-if="entry.json"
          :text="entry.json"
          is-inline
        />
        <span v-else>{{ entry.text || '—' }}</span>
        <button
          v-if="entry.text"
          class="copy-btn"
          :aria-label="'复制 ' + entry.key"
          data-tip="复制值"
          @click="copy(entry.json ?? entry.text)"
        >
          <Copy :size="13" />
        </button>
      </dd>
    </template>
  </dl>
</template>
<script lang="ts" setup>
/** 按出现顺序展示参数与标头，保留同名字段。 */
import { computed } from 'vue'
import { Copy } from 'lucide-vue-next'
import { openMenu, selectedText, copyItem } from '@/renderer/tool/menu'
import { fieldText } from '@/renderer/tool/request-table'
import { copy } from '@/renderer/tool/copy'
import { prettyJson } from '@/renderer/tool/payload'
import Payload from './Payload.vue'

const { items, parse } = defineProps<{ items: [string, string][]; parse?: boolean }>()
const entries = computed(() =>
  items.map(([key, text]) => ({ key, text, json: parse ? prettyJson(text) : undefined }))
)
const fieldMenu = (event: MouseEvent, entry: (typeof entries.value)[number], onName: boolean) => {
  const selection = selectedText(event)
  const name = copyItem('复制字段名', entry.key)
  const value = copyItem('复制字段值', entry.text)
  openMenu(
    event,
    '字段',
    [
      selection ? copyItem('复制选中内容', selection, 'Ctrl+C') : false,
      ...(onName ? [name, value] : [value, name]),
      entry.json ? copyItem('复制格式化 JSON', entry.json) : false,
      copyItem('复制这一项', fieldText([[entry.key, entry.text]], parse))
    ],
    [items.length > 1 && { label: '复制全部字段', icon: Copy, run: () => copy(fieldText(items, parse)) }]
  )
}
</script>
<style lang="less" scoped>
.component--field-list {
  display: grid;
  grid-template-columns: minmax(88px, 32%) minmax(0, 1fr);
  .key,
  .value {
    min-width: 0;
    overflow-wrap: anywhere;
    padding: 7px 0;
    border-bottom: 1px solid var(--soft);
    font: 12px/19px var(--mono);
  }
  .key {
    color: var(--muted);
    padding-right: 14px;
  }
  .value {
    position: relative;
    color: var(--text);
    padding-right: 22px;
    white-space: pre-wrap;
  }
  .copy-btn {
    .icon-btn();
    position: absolute;
    top: 5px;
    right: -2px;
    min-height: 22px;
    width: 22px;
    opacity: 0;
  }
  .key:hover + .value .copy-btn,
  .value:hover .copy-btn,
  .copy-btn:focus-visible {
    opacity: 1;
  }
  .key:nth-last-child(2),
  .value:last-child {
    border-bottom: none;
  }
}
</style>
