<template>
  <section class="view--page-console">
    <header class="toolbar">
      <label class="search-field">
        <Search :size="15" />
        <input
          id="console-search"
          v-model="term"
          class="search-input"
          type="search"
          aria-label="搜索日志"
          placeholder="搜索日志内容或文件名…"
          spellcheck="false"
        />
        <kbd
          v-if="!term"
          class="shortcut"
        >
          Ctrl F
        </kbd>
      </label>

      <select
        v-if="names.length > 1 || name"
        v-model="name"
        class="form--select source"
        aria-label="网页"
      >
        <option
          class="option"
          value=""
        >
          全部网页
        </option>
        <option
          v-for="item in names"
          :key="item"
          class="option"
          :value="item"
        >
          {{ item }}
        </option>
      </select>

      <div class="levels">
        <button
          v-for="item in levels"
          :key="item.key"
          class="level-btn"
          :aria-pressed="level === item.key"
          @click="level = item.key"
        >
          {{ item.label }}
          <span
            v-if="item.count"
            class="count"
          >
            {{ item.count }}
          </span>
        </button>
      </div>

      <button
        class="clear-btn"
        aria-label="清空控制台"
        data-tip="清空控制台"
        :disabled="!entries.length"
        @click="clear"
      >
        <Trash2 :size="15" />
      </button>
    </header>

    <div
      v-show="shown.length"
      ref="list"
      class="list"
      aria-label="网页日志"
    >
      <template
        v-for="item in shown"
        :key="item.seq"
      >
        <div
          v-if="item.level === 'open'"
          class="open-row"
          :data-copy="item.text"
        >
          <span class="open-text">打开 {{ item.text }}</span>
          <span class="time">{{ formatTime(item.at) }}</span>
        </div>
        <div
          v-else
          class="log-row"
          :class="'is-' + item.level"
          :data-copy="item.text"
        >
          <span class="mark">{{ marks[item.level] }}</span>
          <span
            v-if="item.parts"
            class="text"
          >
            <template
              v-for="(part, index) in item.parts"
              :key="index"
            >
              <span
                v-if="index"
                v-text="' '"
              />
              <ObjectTree
                v-if="part.items"
                :value="toValue(part)"
                :load="loadObject"
              />
              <span
                v-else
                v-text="part.text"
              />
            </template>
          </span>
          <span
            v-else
            class="text"
            v-text="item.text"
          />
          <span
            class="meta"
            :data-tip="item.name + (item.source ? '\n' + item.source : '')"
          >
            <span
              v-if="item.source"
              class="place"
            >
              {{ shortSource(item.source) }}
            </span>
            <span class="time">{{ formatTime(item.at) }}</span>
          </span>
        </div>
      </template>
    </div>

    <div
      v-if="!shown.length"
      class="empty-state"
    >
      <Empty
        :label="empty.title"
        :is-filtered="isFiltered"
      />
      <p class="empty-title">{{ empty.title }}</p>
      <p
        v-if="empty.hint"
        class="empty-desc"
      >
        {{ empty.hint }}
      </p>
    </div>
  </section>
</template>
<script lang="ts" setup>
/** 汇总所有经过代理的网页日志，适合没有开发者工具的 WebView 和游戏内网页。 */
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Search, Trash2 } from 'lucide-vue-next'
import type { ConsoleValue, PageLog, PagePart } from '@/module/debug'
import { limit } from '@/config/limit'
import Empty from '@/renderer/component/Empty.vue'
import ObjectTree, { type LoadObject } from '@/renderer/component/ObjectTree.vue'
import { workbench } from '@/renderer/store/workbench'

const props = defineProps<{ active: boolean }>()
const { state, rules } = workbench

const entries = shallowRef<PageLog[]>([])
const term = ref('')
const name = ref('')
const level = ref<'all' | 'log' | 'warn' | 'error'>('all')
const list = ref<HTMLElement>()

const names = computed(() => [...new Set(entries.value.map((item) => item.name))])
const inPage = computed(() =>
  name.value ? entries.value.filter((item) => item.name === name.value) : entries.value
)
const levels = computed(() => {
  const count = (key: PageLog['level']) => inPage.value.filter((item) => item.level === key).length
  return [
    { key: 'all' as const, label: '全部', count: 0 },
    { key: 'log' as const, label: '日志', count: 0 },
    { key: 'warn' as const, label: '警告', count: count('warn') },
    { key: 'error' as const, label: '错误', count: count('error') }
  ]
})
const isFiltered = computed(() => Boolean(term.value.trim() || name.value || level.value !== 'all'))
const shown = computed(() => {
  const text = term.value.trim().toLowerCase()
  return inPage.value.filter((item) => {
    if (level.value === 'log' && !['log', 'info', 'debug'].includes(item.level)) return false
    if ((level.value === 'warn' || level.value === 'error') && item.level !== level.value) return false
    return !text || item.text.toLowerCase().includes(text) || !!item.source?.toLowerCase().includes(text)
  })
})

const empty = computed(() => {
  if (entries.value.length) return { title: '没有符合条件的日志', hint: '' }
  const { proxy, https } = state.value ?? {}
  if (!proxy?.isRunning)
    return { title: '代理还没有启动', hint: '打开侧栏的环境开关，再让网页或 App 使用本机代理。' }
  if (!proxy.isWatchingPages)
    return {
      title: '自动抓取已关闭',
      hint: '打开右上角的「自动抓取」，或在需要的规则后面加上 log://名称。'
    }
  if (!rules.value.some((rule) => rule.isEnabled))
    return { title: '没有启用的规则', hint: '这里只抓取命中规则的网页。请先在「代理规则」里添加网页的域名。' }
  return {
    title: '等待网页日志',
    hint:
      '打开或刷新命中规则的网页，它的日志和报错会显示在这里。' +
      (https?.isEnabled ? '' : 'HTTPS 网页需要先打开「允许 HTTPS」。') +
      '调试浏览器里的网页请看它自己的开发者工具。'
  }
})

const marks: Record<PageLog['level'], string> = {
  log: '·',
  info: '·',
  debug: '·',
  warn: '!',
  error: '✕',
  open: ''
}
const formatTime = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
/** 网站首页没有文件名，与 Chrome 一样写成 (index)。 */
const shortSource = (source: string) => {
  const file = source.slice(source.lastIndexOf('/') + 1)
  return file.startsWith(':') ? '(index)' + file : file
}

/** 对象内容已经随日志保存，展开时直接从本地读取。 */
const ids = new WeakMap<PagePart, string>()
let parts = new Map<string, PagePart>()
let partId = 0
const toValue = (part: PagePart): ConsoleValue => {
  if (!part.items?.length) return { kind: part.kind, text: part.text }
  let id = ids.get(part)
  if (!id) {
    id = String(++partId)
    ids.set(part, id)
    parts.set(id, part)
  }
  return { kind: part.kind, text: part.text, id }
}
const loadObject: LoadObject = async ({ id }) => ({
  props: parts.get(id)?.items?.map((item) => ({ name: item.name, value: toValue(item.value) }))
})

/** 正在往上翻看时，不被新日志拉回底部。 */
const isAtBottom = () => {
  const el = list.value
  return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 24
}
const scrollBottom = async () => {
  await nextTick()
  if (list.value) list.value.scrollTop = list.value.scrollHeight
}

let floor = 0
let timer: ReturnType<typeof setTimeout> | undefined
const reset = () => {
  entries.value = []
  parts = new Map()
  name.value = ''
}
const load = async () => {
  clearTimeout(timer)
  const result = await window.wavelock.debug({ kind: 'console', after: entries.value.at(-1)?.seq ?? floor })
  if (!props.active) return
  const data = result.success ? result.data.console : undefined
  if (data) {
    if (data.floor > floor) {
      floor = data.floor
      reset()
    }
    const last = entries.value.at(-1)?.seq ?? 0
    const next = data.entries.filter((item) => item.seq > last)
    if (next.length) {
      const isFollowing = isAtBottom()
      entries.value = [...entries.value, ...next].slice(-limit.pageLogs)
      if (isFollowing) void scrollBottom()
    }
  }
  clearTimeout(timer)
  timer = setTimeout(load, 300)
}
const clear = async () => {
  await window.wavelock.debug({ kind: 'consoleClear' })
  await load()
}
watch(
  () => props.active,
  (active) => {
    clearTimeout(timer)
    if (active) void load().then(scrollBottom)
  },
  { immediate: true }
)
watch([level, name, term], scrollBottom)
onBeforeUnmount(() => clearTimeout(timer))
</script>
<style lang="less" scoped>
.view--page-console {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;

  .toolbar {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 8px;
    min-height: var(--tool-bar);
    padding: 8px 12px;
    border-bottom: var(--hairline);
  }

  .search-field {
    display: flex;
    align-items: center;
    gap: 7px;
    flex: 1;
    min-width: 0;
    height: 30px;
    padding: 0 7px 0 9px;
    .quiet-field();
    color: var(--muted);
  }

  .search-input {
    min-width: 0;
    flex: 1;
    font-size: 13px;
    color: var(--ink);
  }

  .shortcut {
    .shortcut-key();
  }

  .source {
    flex-shrink: 0;
    max-width: 260px;
    height: 30px;
    padding: 0 8px;
    border-radius: 6px;
    overflow: hidden;
    font-size: 13px;
    color: var(--text);
    field-sizing: content;

    &:hover,
    &:open {
      background: var(--hover);
    }
  }

  .levels {
    .segments();
  }

  .level-btn {
    .segment();
  }

  .count {
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    color: var(--subtle);
  }

  .clear-btn {
    .icon-btn();
  }

  .list {
    flex: 1;
    min-height: 0;
    overflow: auto;
    font: 12px/20px var(--mono);
  }

  .open-row,
  .log-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 4px 16px 4px 12px;
    border-bottom: var(--hairline);
  }

  .open-row {
    padding-left: 34px;
    background: var(--rail);
    font: 12px/20px var(--body);
    color: var(--muted);
  }

  .open-text {
    flex: 1;
    min-width: 0;
    word-break: break-all;
  }

  .log-row {
    color: var(--ink);

    &.is-debug {
      color: var(--muted);
    }

    &.is-warn {
      background: var(--warning-soft);
      color: var(--warning);
    }

    &.is-error {
      background: var(--alert);
      color: var(--danger);
    }
  }

  .mark {
    flex-shrink: 0;
    width: 14px;
    text-align: center;
    opacity: 0.75;
    user-select: none;
  }

  .text {
    flex: 1;
    min-width: 0;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .meta {
    display: inline-flex;
    flex-shrink: 0;
    gap: 10px;
    user-select: none;
  }

  .meta,
  .time {
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }

  .place {
    max-width: 200px;
    .ellipsis();
  }

  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    flex: 1;
    padding: 32px;
    text-align: center;

    :deep(.component--empty) {
      flex: none;
    }
  }

  .empty-title {
    margin-top: 4px;
    font: 600 14px/1.5 var(--body);
    color: var(--ink);
  }

  .empty-desc {
    max-width: 460px;
    margin-top: 6px;
    font: 13px/1.7 var(--body);
    color: var(--muted);
  }

  @media (max-width: 860px) {
    .shortcut,
    .place {
      display: none;
    }
  }
}
</style>
