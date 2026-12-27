<template>
  <span class="component--object-tree">
    <button
      v-if="value.id"
      type="button"
      class="node-toggle"
      :class="{ 'is-dim': isDim }"
      :aria-expanded="isOpen"
      :aria-label="(isOpen ? '收起 ' : '展开 ') + (name ?? value.text)"
      @click="toggle"
    >
      <ChevronRight
        class="node-arrow"
        :class="{ 'is-open': isOpen }"
        :size="12"
      />
      <span class="node-line">
        <span
          v-if="label"
          class="node-name"
          v-text="label"
        />
        <span
          v-if="value.text"
          :class="'is-' + value.kind"
          v-text="value.text"
        />
      </span>
    </button>
    <span
      v-else
      class="node-leaf"
      :class="{ 'is-dim': isDim }"
    >
      <span
        class="node-name"
        v-text="label"
      />
      <button
        v-if="getter"
        type="button"
        class="node-getter"
        :aria-label="'读取 ' + name"
        data-tip="点击读取这个属性"
        @click="emit('read')"
        v-text="'(...)'"
      />
      <span
        v-else
        :class="'is-' + value.kind"
        v-text="value.text"
      />
    </span>

    <span
      v-if="isOpen"
      class="node-children"
    >
      <span
        v-if="note"
        class="node-note"
      >
        {{ note }}
      </span>
      <ObjectTree
        v-for="(item, index) in items"
        :key="index"
        :name="item.name"
        :value="item.value"
        :getter="item.getter"
        :is-dim="item.isDim"
        :load="load"
        @read="readItem(index)"
      />
    </span>
  </span>
</template>
<script lang="ts" setup>
/** 控制台对象：先显示一行摘要，展开时才读取下一层属性。 */
import { computed, ref } from 'vue'
import { ChevronRight } from 'lucide-vue-next'
import type { ConsoleProp, ConsoleValue } from '@/module/debug'

/** 传入 getter 时只读取这一个属性，否则返回下一层全部属性。 */
export type LoadObject = (input: {
  id: string
  range?: ConsoleValue['range']
  getter?: string
}) => Promise<{ props?: ConsoleProp[]; value?: ConsoleValue; message?: string }>

const props = defineProps<{
  value: ConsoleValue
  load: LoadObject
  name?: string
  getter?: ConsoleProp['getter']
  isDim?: boolean
}>()
const emit = defineEmits<{ read: [] }>()

/** 数组分段只有名称，没有值。 */
const label = computed(() => (props.name === undefined ? '' : props.name + (props.value.text ? ': ' : '')))
const isOpen = ref(false)
const items = ref<ConsoleProp[]>([])
const note = ref('')

const toggle = async () => {
  isOpen.value = !isOpen.value
  if (!isOpen.value || items.value.length || !props.value.id) return
  note.value = '正在读取…'
  const reply = await props.load({ id: props.value.id, range: props.value.range })
  items.value = reply.props ?? []
  note.value = reply.message ?? (items.value.length ? '' : '没有属性')
}

const readItem = async (index: number) => {
  const item = items.value[index]
  if (!item?.getter) return
  const reply = await props.load(item.getter)
  items.value[index] = {
    ...item,
    getter: undefined,
    value: reply.value ?? { kind: 'empty', text: reply.message ?? '读取失败' }
  }
}
</script>
<style lang="less" scoped>
.component--object-tree {
  display: inline-block;
  max-width: 100%;
  vertical-align: top;

  .node-toggle {
    display: inline-flex;
    align-items: flex-start;
    max-width: 100%;
    border-radius: 4px;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;

    &:hover {
      background: color-mix(in srgb, currentcolor 7%, transparent);
    }
  }

  .node-arrow {
    flex-shrink: 0;
    margin: 4px 2px 0 0;
    opacity: 0.6;
    transition: transform var(--speed);

    &.is-open {
      transform: rotate(90deg);
    }
  }

  .node-line {
    min-width: 0;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .node-leaf {
    display: block;
    padding-left: 14px;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .node-children {
    display: block;
    padding-left: 14px;
    color: var(--ink);

    > .component--object-tree {
      display: block;
    }
  }

  .node-name {
    color: var(--syn-key);
  }

  .is-dim .node-name {
    color: var(--muted);
  }

  .node-note {
    display: block;
    padding-left: 14px;
    color: var(--muted);
  }

  .node-getter {
    border-radius: 4px;
    font: inherit;
    color: var(--muted);
    cursor: pointer;

    &:hover {
      color: var(--accent);
    }
  }

  .node-children .is-string {
    color: var(--syn-string);
  }

  .node-children .is-number {
    color: var(--accent-ink);
  }

  .is-empty {
    color: var(--muted);
  }
}
</style>
