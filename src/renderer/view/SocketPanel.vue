<template>
  <section class="socket-panel">
    <Inbox
      v-if="!connections.length"
      class="empty"
      aria-label="暂无 WebSocket 连接"
    />
    <template v-else>
      <div class="bar">
        <span
          class="dot"
          :class="{ live: flow }"
          :data-tip="flow ? '连接中' : '历史消息 · 连接已关闭或不可操作'"
        ></span>
        <select
          v-model="id"
          aria-label="WebSocket 连接"
          class="form--select grow"
          :disabled="busy"
        >
          <option
            v-for="item in connections"
            :key="item.id"
            :value="item.id"
          >
            {{ item.url }} · {{ item.id.slice(0, 6) }}
          </option>
        </select>
        <button
          :data-tip="frozen ? '继续刷新' : '暂停刷新，转发不受影响'"
          :aria-label="frozen ? '继续刷新' : '暂停刷新'"
          :aria-pressed="frozen"
          @click="freeze"
        >
          <component
            :is="frozen ? Play : Pause"
            :size="15"
          />
        </button>
        <button
          aria-label="清空当前连接的消息"
          data-tip="仅清空当前连接的消息"
          :disabled="!frames.length || busy"
          @click="clear"
        >
          <Trash2 :size="15" />
        </button>
      </div>
      <div
        v-if="flow"
        class="bar modes"
      >
        <template
          v-for="side in directions"
          :key="side"
        >
          <span>{{ side === 'send' ? '↑ 发送' : '↓ 接收' }}</span>
          <select
            class="form--select"
            :aria-label="side === 'send' ? '发送模式' : '接收模式'"
            :value="flow[side]"
            :disabled="busy"
            @change="control(side, ($event.target as HTMLSelectElement).value as FlowMode)"
          >
            <option value="pass">正常转发</option>
            <option value="pause">暂停转发</option>
            <option
              v-if="flow[side] === 'step'"
              value="step"
            >
              等待一条
            </option>
            <option
              :disabled="!flow.canIgnore"
              value="ignore"
            >
              {{ flow.canIgnore ? '忽略消息' : '压缩连接不可忽略' }}
            </option>
          </select>
          <button
            v-if="flow[side] === 'pause'"
            :disabled="busy"
            @click="control(side, 'step')"
          >
            放行一条
          </button>
        </template>
      </div>
      <div class="bar">
        <input
          v-model="query"
          class="grow"
          type="search"
          aria-label="搜索消息"
          placeholder="搜索消息"
        />
        <select
          v-model="sideFilter"
          class="form--select"
          aria-label="消息方向"
        >
          <option value="">全部方向</option>
          <option value="send">↑ 发送</option>
          <option value="receive">↓ 接收</option>
        </select>
        <select
          v-model="typeFilter"
          class="form--select"
          aria-label="消息类型"
        >
          <option value="">全部类型</option>
          <option
            v-for="(name, type) in types"
            :key="type"
            :value="type"
          >
            {{ name }}
          </option>
        </select>
        <span data-tip="每个连接最多显示最近 200 条消息">{{ filtered.length }} / {{ frames.length }}</span>
      </div>
      <div class="list">
        <Inbox
          v-if="!filtered.length"
          class="empty"
          aria-label="暂无匹配消息"
        />
        <button
          v-for="item in filtered"
          :key="item.seq"
          class="packet"
          :aria-pressed="selected?.seq === item.seq"
          @click="select(item)"
        >
          <time>{{ time(item.at) }}</time>
          <span :class="{ sent: item.direction === 'send' }">
            {{ item.direction === 'send' ? '↑' : '↓' }} {{ item.manual ? '手动' : types[item.type] }}
          </span>
          <code>{{ (item.text || item.hex || types[item.type]).slice(0, 180) }}</code>
          <span>{{ item.size }} B</span>
        </button>
      </div>
      <div
        v-if="selected"
        class="detail"
      >
        <div class="bar">
          <span class="grow">
            {{ time(selected.at) }} · {{ selected.direction === 'send' ? '发往服务端' : '发往客户端' }} ·
            {{ types[selected.type] }} · {{ selected.size }} B
            {{
              selected.limited === 'truncated'
                ? ' · 预览已截断'
                : selected.limited === 'redacted'
                  ? ' · 已脱敏'
                  : ''
            }}
          </span>
          <button
            v-if="formatted"
            :aria-pressed="!raw"
            @click="raw = !raw"
          >
            {{ raw ? '格式化' : '原文' }}
          </button>
          <button
            v-if="selected.hex && selected.text"
            :aria-pressed="hex"
            @click="hex = !hex"
          >
            Hex
          </button>
          <button
            :disabled="!display"
            aria-label="复制消息"
            data-tip="复制当前视图"
            @click="copy(display)"
          >
            <Copy :size="14" />
          </button>
          <button
            v-if="flow && ['text', 'binary'].includes(selected.type)"
            :disabled="!!selected.limited || busy"
            :data-tip="selected.limited ? '脱敏或截断的消息不能重发' : '填入编辑框，确认后发送'"
            @click="replay(selected)"
          >
            编辑重发
          </button>
          <button
            aria-label="收起消息"
            @click="selected = undefined"
          >
            <X :size="14" />
          </button>
        </div>
        <pre v-if="display">{{ display }}</pre>
      </div>
      <div
        v-if="flow"
        class="composer"
      >
        <textarea
          ref="editor"
          v-model="draft"
          :readonly="busy"
          :placeholder="
            format === 'hex'
              ? '十六进制，例如 01 02 ff'
              : format === 'ping'
                ? 'Ping 内容（可留空）'
                : '输入文本或 JSON'
          "
          aria-label="发送内容"
          rows="2"
          @keydown.ctrl.enter.prevent="send"
          @keydown.meta.enter.prevent="send"
        ></textarea>
        <div class="bar">
          <select
            class="form--select"
            v-model="direction"
            aria-label="发送到"
            :disabled="busy"
          >
            <option value="send">↑ 发往服务端</option>
            <option value="receive">↓ 发往客户端</option>
          </select>
          <select
            class="form--select"
            v-model="format"
            aria-label="发送格式"
            :disabled="busy"
          >
            <option value="text">文本</option>
            <option value="json">JSON</option>
            <option value="hex">Hex</option>
            <option value="ping">Ping</option>
          </select>
          <span
            class="grow"
            role="status"
          >
            {{ notice }}
          </span>
          <button
            class="post"
            :disabled="busy"
            data-tip="Ctrl + Enter · 手动消息不受暂停和忽略影响"
            @click="send"
          >
            <SendHorizontal :size="14" />
            发送
          </button>
        </div>
      </div>
      <span
        v-else-if="notice"
        role="status"
      >
        {{ notice }}
      </span>
    </template>
  </section>
</template>
<script lang="ts" setup>
/** 草稿只属于当前连接，选中历史消息不会自动发送。 */
import { computed, nextTick, onUnmounted, ref, shallowRef, watch } from 'vue'
import { Copy, Inbox, Pause, Play, SendHorizontal, Trash2, X } from 'lucide-vue-next'
import type { Frame, FlowMode, FlowState, SocketMessage, DebugCommand } from '@/module/debug'
import type { Traffic } from '@/type/traffic'
import { copy } from '@/renderer/tool/copy'
import { prettyJson } from '@/renderer/tool/payload'
import { workbench } from '@/renderer/store/workbench'
const props = defineProps<{ row?: Traffic }>()
const connections = computed(() => workbench.requests.value.filter((item) => item.status === 101))
const id = ref(props.row?.status === 101 ? props.row.id : '')
const frames = shallowRef<Frame[]>([])
const flow = ref<FlowState>()
const selected = shallowRef<Frame>()
const directions = ['send', 'receive'] as const
const types: Record<string, string> = {
  text: '文本',
  binary: '二进制',
  ping: 'Ping',
  pong: 'Pong',
  close: '关闭',
  compressed: '压缩',
  large: '超大消息'
}
const query = ref(''),
  sideFilter = ref(''),
  typeFilter = ref('')
const raw = ref(false),
  hex = ref(false),
  busy = ref(false),
  frozen = ref(false)
const draft = ref(''),
  notice = ref('')
const editor = ref<HTMLTextAreaElement>()
const direction = ref<Frame['direction']>('send')
const format = ref<SocketMessage['format'] | 'json'>('text')
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase()
  return frames.value.filter(
    (item) =>
      (!sideFilter.value || sideFilter.value === item.direction) &&
      (!typeFilter.value || typeFilter.value === item.type) &&
      (!term || item.text.toLowerCase().includes(term) || item.hex?.includes(term.replace(/\s/g, '')))
  )
})
const formatted = computed(() => prettyJson(selected.value?.text ?? ''))
const display = computed(() => {
  const item = selected.value
  if (!item) return ''
  if (item.hex && (hex.value || !item.text)) return item.hex.match(/../g)?.join(' ') ?? ''
  return (!raw.value && formatted.value) || item.text
})
const time = (at: number) =>
  new Date(at).toTimeString().slice(0, 8) + '.' + String(at % 1000).padStart(3, '0')
const select = (item: Frame) => {
  selected.value = selected.value?.seq === item.seq ? undefined : item
  raw.value = false
  hex.value = item.type === 'binary'
}
const replay = async (item: Frame) => {
  if (item.limited) return
  draft.value = item.hex ?? item.text
  format.value = item.type === 'binary' ? 'hex' : prettyJson(item.text) ? 'json' : 'text'
  direction.value = item.direction
  notice.value = ''
  await nextTick()
  editor.value?.focus({ preventScroll: true })
  editor.value?.parentElement?.scrollIntoView({ block: 'nearest' })
}
let version = 0
const refresh = async () => {
  if (!id.value || busy.value || !window.wavelock?.debug) return
  const current = ++version
  const result = await window.wavelock.debug({
    kind: 'frames',
    id: id.value,
    after: frames.value[0]?.seq ?? 0,
    stateOnly: frozen.value
  })
  if (current !== version) return
  if (!result.success) {
    notice.value = result.message
    return
  }
  flow.value = result.data.flow
  if (!frozen.value && result.data.frames) {
    const latest = result.data.frames.reverse()
    frames.value = result.data.appendFrames ? latest.concat(frames.value).slice(0, 200) : latest
  }
}
const run = async (command: DebugCommand) => {
  if (busy.value || !id.value) return
  const current = ++version
  busy.value = true
  notice.value = ''
  try {
    const result = await window.wavelock.debug(command)
    if (current !== version) return
    if (!result.success) {
      notice.value = result.message
      return
    }
    if (result.data.flow) flow.value = result.data.flow
    return true
  } finally {
    if (current === version) {
      busy.value = false
      void refresh()
    }
  }
}
const control = (direction: Frame['direction'], mode: FlowMode) =>
  run({ kind: 'flow', id: id.value, direction, mode })
const clear = async () => {
  if (await run({ kind: 'clearFrames', id: id.value })) {
    frames.value = []
    selected.value = undefined
  }
}
const freeze = () => {
  frozen.value = !frozen.value
  if (!frozen.value) void refresh()
}
const send = async () => {
  if (!flow.value || busy.value) return
  if (!draft.value && format.value !== 'ping') {
    notice.value = '请输入发送内容'
    return
  }
  if (draft.value.length > 768 * 1024) {
    notice.value = '单条发送内容不能超过 256 KiB'
    return
  }
  if (format.value === 'json') {
    try {
      JSON.parse(draft.value)
    } catch {
      notice.value = 'JSON 格式无效，请检查后发送'
      return
    }
  }
  if (
    await run({
      kind: 'sendFrame',
      id: id.value,
      message: {
        direction: direction.value,
        format: format.value === 'json' ? 'text' : format.value,
        content: draft.value
      }
    })
  ) {
    notice.value = direction.value === 'send' ? '已发往服务端' : '已发往客户端'
  }
}
watch(
  connections,
  (items) => {
    if (!items.some((item) => item.id === id.value)) id.value = items[0]?.id ?? ''
  },
  { immediate: true }
)
watch(
  id,
  () => {
    version++
    frames.value = []
    flow.value = undefined
    selected.value = undefined
    frozen.value = busy.value = false
    direction.value = 'send'
    format.value = 'text'
    draft.value = notice.value = ''
    query.value = sideFilter.value = typeFilter.value = ''
    void refresh()
  },
  { immediate: true }
)
watch([query, sideFilter, typeFilter], () => {
  selected.value = undefined
})
watch([draft, direction, format], () => {
  notice.value = ''
})
const timer = setInterval(refresh, 850)
onUnmounted(() => {
  clearInterval(timer)
  version++
})
</script>
<style lang="less" scoped>
.socket-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  font-size: 12px;
  .bar,
  button {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .bar {
    flex-wrap: wrap;
    color: var(--muted);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--subtle);
    &.live {
      background: var(--recording);
    }
  }
  .grow {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .modes select {
    max-width: 128px;
    margin-right: 6px;
  }
  input,
  select,
  textarea {
    border: var(--border);
    border-radius: 8px;
    background: var(--paper);
    padding: 6px 9px;
    color: var(--ink);
    height: 31px;
  }
  .form--select {
    padding-right: 24px;
  }
  input {
    min-width: 115px;
  }
  button {
    padding: 0 8px;
    min-height: 30px;
    border-radius: 7px;
    white-space: nowrap;
    color: var(--ink);
  }
  button:hover:enabled,
  button[aria-pressed='true'] {
    background: var(--soft);
  }
  .list {
    height: clamp(136px, 28vh, 360px);
    overflow: auto;
    border-block: var(--hairline);
    position: relative;
  }
  @media (max-height: 700px) {
    &:has(.detail) .list {
      height: 98px;
    }
  }
  .empty {
    display: block;
    margin: 38px auto;
    color: var(--subtle);
  }
  .packet {
    width: 100%;
    display: grid;
    grid-template-columns: 90px 60px minmax(0, 1fr) 64px;
    text-align: left;
    min-height: 32px;
    time,
    code {
      font: 12px var(--mono);
    }
    code {
      text-overflow: ellipsis;
      overflow: hidden;
    }
    time,
    span {
      color: var(--muted);
    }
    span:last-child {
      text-align: right;
    }
    .sent {
      color: var(--recording);
    }
  }
  pre,
  textarea {
    font: 12px/1.6 var(--mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  pre {
    max-height: 18vh;
    overflow: auto;
    background: var(--rail);
    border-radius: 8px;
    padding: 10px;
    margin-top: 4px;
    user-select: text;
  }
  textarea {
    width: 100%;
    resize: vertical;
    min-height: 62px;
    max-height: 28vh;
    display: block;
    margin-bottom: 7px;
  }
  .post {
    background: var(--ink);
    color: var(--paper);
    padding: 0 12px;
    &:hover:enabled {
      background: var(--text);
    }
  }
}
</style>
