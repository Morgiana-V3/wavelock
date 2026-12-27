<template>
  <Dialog
    title="操作录制"
    hint="只保存在这台电脑上。密码不会记录，其他输入内容会保留。"
    is-large
    @close="emit('close')"
  >
    <template #tools>
      <button
        class="shot-switch"
        role="switch"
        :aria-checked="hasShots"
        data-tip="每步操作后截一张图，从下次录制开始生效。\n排查样式错乱、白屏时打开，平时不需要"
        @click="hasShots = !hasShots"
      >
        录制时截图
        <span
          class="track"
          :class="{ 'is-on': hasShots }"
        />
      </button>
    </template>
    <div class="view--trace-dialog">
      <div
        v-if="!items.length"
        class="empty"
      >
        <p>还没有录制。点「录制」后操作一遍网页，停止后会出现在这里。</p>
      </div>
      <template v-else>
        <div
          class="list"
          role="listbox"
          aria-label="录制"
        >
          <button
            v-for="item in items"
            :key="item.id"
            class="item"
            :class="{ 'is-active': item.id === currentId }"
            role="option"
            :aria-selected="item.id === currentId"
            @click="currentId = item.id"
          >
            <span class="item-name">
              <component
                :is="item.source === 'phone' ? Smartphone : Globe"
                :size="13"
              />
              <span class="name">{{ item.name }}</span>
            </span>
            <span class="item-meta">
              {{ formatDate(item.startedAt) }} · {{ formatClock(item.durationMs) }}
              <span
                v-if="item.counts.errors"
                class="errors"
              >
                {{ item.counts.errors }} 个报错
              </span>
            </span>
          </button>
        </div>

        <section
          v-if="current"
          class="detail"
        >
          <header class="detail-bar">
            <input
              v-model="name"
              class="name-input"
              aria-label="录制名称"
              maxlength="60"
              spellcheck="false"
              @change="rename"
              @keydown.enter="($event.target as HTMLInputElement).blur()"
            />
            <button
              class="copy-btn"
              :disabled="!trace"
              data-tip="复制一段说明，粘贴给 Agent 就能读取这份录制"
              @click="copyPrompt"
            >
              <Bot :size="14" />
              复制给 Agent
            </button>
            <button
              class="tool-btn"
              aria-label="打开文件夹"
              data-tip="打开文件夹"
              @click="act({ kind: 'reveal', id: current.id })"
            >
              <FolderOpen :size="15" />
            </button>
            <button
              class="tool-btn"
              aria-label="导出录制"
              data-tip="导出给其他人"
              @click="isExporting = true"
            >
              <Download :size="15" />
            </button>
            <button
              class="tool-btn"
              aria-label="删除录制"
              data-tip="删除"
              @click="isRemoving = true"
            >
              <Trash2 :size="15" />
            </button>
          </header>
          <div class="filters">
            <button
              v-for="item in filters"
              :key="item.key"
              class="filter"
              :aria-pressed="filter === item.key"
              @click="filter = item.key"
            >
              {{ item.label }}
              <span class="count">{{ item.count }}</span>
            </button>
          </div>
          <p
            v-if="issue"
            class="issue"
          >
            {{ issue }}
          </p>
          <div
            v-else
            class="events"
          >
            <template
              v-for="item in shown"
              :key="item.event.id"
            >
              <button
                class="event"
                :class="{
                  'is-step': item.isStep,
                  'is-failed': item.isFailed,
                  'is-open': opened === item.event.id
                }"
                :aria-expanded="opened === item.event.id"
                @click="toggle(item.event)"
              >
                <span class="time">{{ formatClock(item.event.at) }}</span>
                <span class="label">{{ item.label }}</span>
                <span class="text">{{ item.text }}</span>
                <span
                  v-if="item.event.type === 'request'"
                  class="status"
                >
                  {{ getStatus(item.event) }}
                </span>
              </button>
              <div
                v-if="opened === item.event.id"
                class="more"
              >
                <img
                  v-if="detail?.shot"
                  class="shot"
                  :src="detail.shot"
                  alt="操作后的截图"
                />
                <p
                  v-if="item.event.error"
                  class="note"
                >
                  {{ item.event.error }}
                </p>
                <p
                  v-if="item.event.url && item.event.type !== 'navigate'"
                  class="note"
                  :data-copy="item.event.url"
                >
                  {{ item.event.url }}
                </p>
                <template
                  v-for="part in bodies"
                  :key="part.label"
                >
                  <h4 class="part">{{ part.label }}</h4>
                  <pre class="body">{{ part.text }}</pre>
                </template>
                <p
                  v-if="detail && !detail.shot && !bodies.length && !item.event.error && !item.event.url"
                  class="note"
                >
                  没有更多内容。
                </p>
              </div>
            </template>
            <p
              v-if="trace && !shown.length"
              class="note is-empty"
            >
              没有符合条件的记录。
            </p>
          </div>
        </section>
      </template>
    </div>
    <ConfirmDialog
      v-if="isRemoving && current"
      title="删除录制？"
      action="确认删除"
      :is-busy="isBusy"
      @confirm="remove"
      @close="isRemoving = false"
    >
      将删除「{{ current.name }}」的全部内容，无法恢复。
    </ConfirmDialog>
    <ExportDialog
      v-if="isExporting && current"
      kind="trace"
      :trace="current"
      @close="isExporting = false"
    />
  </Dialog>
</template>
<script lang="ts" setup>
/** 查看、命名、导出和删除录制。左侧选择，右侧按时间展示。 */
import { computed, ref, shallowRef, watch } from 'vue'
import { Bot, Download, FolderOpen, Globe, Smartphone, Trash2 } from 'lucide-vue-next'
import {
  cancelled,
  isFailed,
  isOperation,
  isStatic,
  type Trace,
  type TraceBody,
  type TraceCommand,
  type TraceEvent
} from '@/module/trace'
import ConfirmDialog from '@/renderer/component/ConfirmDialog.vue'
import Dialog from '@/renderer/component/Dialog.vue'
import { workbench } from '@/renderer/store/workbench'
import { copy } from '@/renderer/tool/copy'
import { describeEvent, formatClock, getPrompt, hasShots } from '@/renderer/tool/trace'
import ExportDialog from './ExportDialog.vue'

const { first } = defineProps<{ first?: string }>()
const emit = defineEmits<{ close: [] }>()
const { state, run, isBusy } = workbench
const items = computed(() => state.value?.trace.items ?? [])
const currentId = ref(first ?? items.value[0]?.id)
const current = computed(() => items.value.find((item) => item.id === currentId.value))
const trace = shallowRef<Trace & { folder: string }>()
const issue = ref('')
const name = ref('')
const opened = ref('')
const detail = shallowRef<{ body?: TraceBody; shot?: string }>()
const isRemoving = ref(false)
const isExporting = ref(false)

watch(
  () => current.value?.id,
  async (id) => {
    trace.value = undefined
    issue.value = ''
    opened.value = ''
    name.value = current.value?.name ?? ''
    if (!id) return
    const result = await window.wavelock.trace(id)
    if (id !== current.value?.id) return
    if (result.success) trace.value = result.data
    else issue.value = result.message
  },
  { immediate: true }
)

const formatDate = (value: number) =>
  new Date(value).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })

type Filter = 'all' | 'step' | 'request' | 'error'
const filter = ref<Filter>('all')
const events = computed(() =>
  (trace.value?.events ?? [])
    .filter((event) => !isStatic(event))
    .map((event) => ({
      event,
      isStep: isOperation(event) || event.type === 'navigate',
      isFailed: isFailed(event),
      ...describeEvent(event)
    }))
)
const pick = (key: Filter) =>
  events.value.filter(
    (item) =>
      key === 'all' ||
      (key === 'step' ? item.isStep : key === 'error' ? item.isFailed : item.event.type === 'request')
  )
const filters = computed(() =>
  (
    [
      ['all', '全部'],
      ['step', '操作'],
      ['request', '请求'],
      ['error', '报错']
    ] as const
  ).map(([key, label]) => ({ key, label, count: pick(key).length }))
)
const shown = computed(() => pick(filter.value))

const getStatus = ({ status, error }: TraceEvent) =>
  status === null ? '未完成' : status || (error === cancelled ? cancelled : '失败')

const toggle = async (event: TraceEvent) => {
  detail.value = undefined
  if (opened.value === event.id || !current.value) {
    opened.value = ''
    return
  }
  opened.value = event.id
  const result = await window.wavelock.traceDetail(current.value.id, event.id)
  if (opened.value !== event.id) return
  detail.value = result.success ? result.data : {}
}
const maxChars = 20_000
const format = (value: string) => {
  let text = value
  try {
    text = JSON.stringify(JSON.parse(value), null, 2)
  } catch {
    // 不是 JSON 时保持原文。
  }
  return text.length > maxChars ? text.slice(0, maxChars) + '\n…（完整内容在录制文件夹里）' : text
}
const bodies = computed(() => {
  const body = detail.value?.body
  if (!body) return []
  const messages = body.messages
    ?.map((item) => (item.direction === 'send' ? '发送 ' : '收到 ') + (item.text || item.size + ' 字节'))
    .join('\n')
  return [
    { label: '请求正文', text: body.requestBody && format(body.requestBody) },
    { label: '响应正文', text: body.responseBody && format(body.responseBody) },
    { label: '消息', text: messages }
  ].filter((item): item is { label: string; text: string } => Boolean(item.text))
})

const act = (operation: TraceCommand) => run({ kind: 'trace', operation })
const copyPrompt = () => {
  if (current.value && trace.value)
    void copy(getPrompt(current.value, trace.value.folder), '已复制，粘贴给 Agent 即可')
}
const rename = () => {
  if (!current.value) return
  const value = name.value.trim()
  if (!value) name.value = current.value.name
  else if (value !== current.value.name) void act({ kind: 'rename', id: current.value.id, name: value })
}
const remove = async () => {
  const id = currentId.value
  if (!id) return
  const index = items.value.findIndex((item) => item.id === id)
  if (!(await act({ kind: 'remove', id }))) return
  isRemoving.value = false
  currentId.value = (items.value[index] ?? items.value[index - 1])?.id
}
</script>
<style lang="less" scoped>
.shot-switch {
  .tool();
  gap: 8px;

  .track {
    .switch-track();
  }
}

.view--trace-dialog {
  display: flex;
  gap: 16px;
  height: 100%;
  min-height: 0;

  .empty {
    display: grid;
    place-items: center;
    flex: 1;
    font-size: 13px;
    color: var(--muted);
  }

  .list {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    gap: 2px;
    width: 216px;
    padding-right: 12px;
    border-right: var(--hairline);
    overflow: auto;
  }

  .item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex-shrink: 0;
    padding: 7px 10px;
    border-radius: 6px;
    text-align: left;
    transition: background var(--speed);

    &:hover {
      background: var(--hover);
    }

    &.is-active {
      background: var(--selected);
    }
  }

  .item-name {
    display: flex;
    align-items: center;
    gap: 6px;
    font: 500 13px/20px var(--body);
    color: var(--ink);

    svg {
      flex-shrink: 0;
      color: var(--muted);
    }

    .name {
      .ellipsis();
    }
  }

  .item-meta {
    font: 12px/18px var(--body);
    font-variant-numeric: tabular-nums;
    color: var(--muted);

    .errors {
      margin-left: 4px;
      color: var(--danger);
    }
  }

  .detail {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
  }

  .detail-bar {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .name-input {
    flex: 1;
    min-width: 0;
    height: 30px;
    padding: 0 8px;
    margin: 0 8px 0 -8px;
    border: 1px solid transparent;
    border-radius: 6px;
    font: 600 14px/1 var(--body);
    color: var(--ink);

    &:hover {
      background: var(--soft);
    }

    &:focus {
      outline: none;
      border-color: var(--accent);
      box-shadow: var(--ring);
    }
  }

  .copy-btn {
    .primary();
    margin-right: 6px;
  }

  .tool-btn {
    .icon-btn();
  }

  .filters {
    .segments();
    align-self: flex-start;
    margin: 10px 0;
  }

  .filter {
    .segment();

    .count {
      font-variant-numeric: tabular-nums;
      color: var(--subtle);
    }
  }

  .issue,
  .note {
    font-size: 12px;
    line-height: 1.6;
    color: var(--muted);
    overflow-wrap: anywhere;
  }

  .events {
    flex: 1;
    min-height: 0;
    overflow: auto;
    border-top: var(--hairline);
  }

  .event {
    display: flex;
    align-items: baseline;
    gap: 10px;
    width: 100%;
    padding: 5px 8px;
    border-radius: 4px;
    font: 12px/20px var(--body);
    color: var(--muted);
    text-align: left;

    &:hover,
    &.is-open {
      background: var(--hover);
    }

    .time {
      flex-shrink: 0;
      font-variant-numeric: tabular-nums;
      color: var(--subtle);
    }

    .label {
      flex-shrink: 0;
      width: 56px;
    }

    .text {
      flex: 1;
      .ellipsis();
    }

    .status {
      flex-shrink: 0;
      font-variant-numeric: tabular-nums;
    }

    &.is-step {
      color: var(--ink);

      .label {
        font-weight: 600;
      }
    }

    &.is-failed {
      color: var(--danger);
    }
  }

  .more {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 8px 14px 54px;

    .shot {
      align-self: flex-start;
      max-width: 100%;
      max-height: 300px;
      border: var(--hairline);
      border-radius: 6px;
    }

    .part {
      margin: 0;
      font: 500 12px/18px var(--body);
      color: var(--muted);
    }

    .body {
      max-height: 260px;
      padding: 10px 12px;
      margin: 0;
      border-radius: 6px;
      background: var(--soft);
      font: 12px/1.6 var(--mono);
      color: var(--text);
      white-space: pre-wrap;
      overflow: auto;
      overflow-wrap: anywhere;
      user-select: text;
    }
  }

  .is-empty {
    padding: 24px 8px;
    text-align: center;
  }

  @media (max-width: 760px) {
    .list {
      width: 160px;
    }
  }
}
</style>
