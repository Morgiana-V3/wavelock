<template>
  <Dialog
    title="网络工具"
    is-wide
    @close="emit('close')"
  >
    <div class="debug-tools">
      <nav>
        <button
          v-for="(label, key) in tabs"
          :key="key"
          :aria-pressed="tab === key"
          @click="choose(key)"
        >
          {{ label }}
          <span v-if="key === 'pause' && info.pending?.length">· {{ info.pending.length }}</span>
        </button>
      </nav>
      <template v-if="tab === 'compose'">
        <div class="line">
          <select
            v-model="method"
            class="form--select"
          >
            <option
              v-for="name in methods"
              :key="name"
            >
              {{ name }}
            </option>
          </select>
          <input
            v-model.trim="url"
            aria-label="请求网址"
            placeholder="https://app.test/api"
            class="grow"
          />
          <button
            class="primary"
            :disabled="busy || !url"
            @click="send"
          >
            <SendHorizontal :size="14" />
            发送
          </button>
        </div>
        <div class="line">
          <b>请求头</b>
          <span class="grow">填入已记录的请求内容</span>
          <button
            v-if="row"
            @click="fill"
          >
            还原
          </button>
        </div>
        <textarea
          v-model="headers"
          :rows="4"
          spellcheck="false"
          placeholder="Content-Type: application/json"
        />
        <template v-if="!['GET', 'HEAD'].includes(method)">
          <b>请求体</b>
          <textarea
            v-model="body"
            spellcheck="false"
            rows="5"
          />
        </template>
        <template v-if="response">
          <b>响应 · {{ response.status }}</b>
          <details>
            <summary>响应头</summary>
            <pre>{{ response.headers }}</pre>
          </details>
          <pre>{{ pretty(response.data) }}</pre>
        </template>
      </template>
      <template v-else-if="tab === 'pages'">
        <div
          v-if="page"
          class="line"
        >
          <select
            v-model="pageId"
            class="grow"
            aria-label="调试页面"
            @change="selectPage"
          >
            <option
              v-for="item in pages"
              :key="item.id"
              :value="item.id"
            >
              {{ item.origin }} · {{ item.log || item.weinre }} · {{ item.id.slice(0, 4) }}
            </option>
          </select>
          <button
            v-if="page.log"
            :aria-pressed="!showDom"
            @click="showDom = false"
          >
            日志
          </button>
          <button
            v-if="page.weinre"
            :aria-pressed="showDom"
            @click="showDom = true"
          >
            元素
          </button>
          <button
            v-if="page.weinre"
            @click="call({ kind: 'weinre', id: page.id })"
          >
            打开 Weinre
          </button>
          <button
            v-if="showDom"
            @click="refreshPages(-1)"
          >
            取消高亮
          </button>
          <button
            v-else
            @click="refreshPages(undefined, true)"
          >
            清空日志
          </button>
        </div>
        <Inbox
          v-else
          class="empty"
          aria-label="在本地开发页启用 log://demo 或 weinre://demo 后刷新"
        />
        <template v-if="page && showDom">
          <button
            v-for="(node, index) in page.nodes"
            :key="index"
            class="element"
            :style="{ paddingLeft: node.depth * 12 + 'px' }"
            :title="node.css"
            @click="refreshPages(index)"
          >
            &lt;{{ node.tag }}&gt;
            <span>{{ node.box }}</span>
            <span class="grow">{{ node.css }}</span>
          </button>
        </template>
        <template v-else-if="page">
          <input
            v-model="logFilter"
            placeholder="筛选日志"
          />
          <div
            v-for="(entry, index) in logs"
            :key="index"
            class="packet"
          >
            <span>{{ new Date(entry.at).toLocaleTimeString() }} · {{ entry.level }}</span>
            <pre>{{ entry.text }}</pre>
          </div>
        </template>
      </template>
      <SocketPanel
        v-else-if="tab === 'frames'"
        :row="row"
      />
      <template v-else-if="tab === 'pause'">
        <div class="line">
          <select
            v-model="stage"
            class="form--select"
          >
            <option value="request">请求前</option>
            <option value="response">响应后</option>
          </select>
          <input
            class="grow"
            v-model.trim="match"
            placeholder="网址包含…"
            aria-label="断点匹配条件"
          />
          <button
            class="primary"
            :disabled="!match"
            @click="configure(stage)"
          >
            应用
          </button>
          <button
            :disabled="info.stage === 'off'"
            @click="configure('off')"
          >
            关闭
          </button>
        </div>
        <span>
          {{
            info.stage === 'off'
              ? '未启用'
              : (info.stage === 'request' ? '请求前' : '响应后') + ' · ' + info.match
          }}
          · 等待 60 秒后自动放行
        </span>
        <Inbox
          v-if="!info.pending?.length"
          class="empty"
        />
        <div
          class="packet"
          v-for="point in info.pending"
          :key="point.id"
        >
          <b>{{ point.stage === 'request' ? '请求' : '响应' }} {{ point.status }} · {{ point.url }}</b>
          <textarea
            v-if="point.body !== undefined"
            :value="edits[point.id] ?? point.body"
            @input="edits[point.id] = ($event.target as HTMLTextAreaElement).value"
            rows="5"
          />
          <div class="line">
            <button @click="release(point.id, true)">终止</button>
            <button
              class="primary"
              @click="release(point.id, false)"
            >
              {{ edits[point.id] === undefined ? '原样放行' : '修改并放行' }}
            </button>
          </div>
        </div>
      </template>
      <template v-else-if="tab === 'har'">
        <div class="line">
          <b class="grow">HAR 1.2 · {{ ids.length }} 条可见请求</b>
          <button @click="picker?.click()">导入</button>
          <button
            class="primary"
            :disabled="!ids.length"
            @click="download"
          >
            导出
          </button>
        </div>
        <span>导出 HAR 文本。导入会追加到最近 500 条记录，较早的记录可能被移除。</span>
        <input
          hidden
          type="file"
          accept=".har,.json"
          ref="picker"
          @change="loadHar"
        />
      </template>
      <template v-else>
        <div class="line">
          <select
            class="form--select grow"
            v-model="address"
          >
            <option
              v-for="a in state?.addresses"
              :key="a.ip"
              :value="a.ip"
            >
              {{ a.name }} · {{ a.ip }}
            </option>
          </select>
          <button
            class="primary"
            :disabled="!address && !info.lan"
            @click="lan"
          >
            {{ info.lan ? '停止手机代理' : '开始配对' }}
          </button>
        </div>
        <template v-if="info.lan">
          <img
            v-if="info.lan.qr"
            class="qr"
            :src="info.lan.qr"
            alt="手机代理配对二维码"
          />
          <b>
            {{ info.lan.isPaired ? '已配对' : '请先用手机扫码' }} ·
            {{ info.lan.origin.replace('http://', '') }}
          </b>
          <code v-if="info.lan.isPaired">{{ info.lan.origin }}/proxy.pac</code>
          <span>
            在 Wi-Fi 的自动代理中填入 PAC 地址。手动模式仅选定站点可用。结束后关闭代理，配对一小时后失效。
          </span>
        </template>
        <span v-else>请先启用 HTTPS，在可信局域网内配对自己的测试手机。</span>
      </template>
      <p
        v-if="message"
        role="status"
      >
        {{ message }}
      </p>
    </div>
  </Dialog>
</template>
<script setup lang="ts">
/** 从请求快照创建草稿。切换工具不会把流量中的值自动发送给其他站点。 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Inbox, SendHorizontal } from 'lucide-vue-next'
import Dialog from '@/renderer/component/Dialog.vue'
import SocketPanel from './SocketPanel.vue'
import { workbench } from '@/renderer/store/workbench'
import type { Traffic } from '@/type/traffic'
import type { DebugCommand, DebugResult, Draft } from '@/module/debug'
import type { PageState } from '@/module/debug'
const tabs = {
  compose: '构造请求',
  frames: '消息帧',
  pages: '页面调试',
  pause: '断点',
  har: 'HAR',
  lan: '手机代理'
}
type Tab = keyof typeof tabs
const props = defineProps<{ initial: Tab; row?: Traffic; ids: string[] }>()
const emit = defineEmits<{ close: [] }>()
const { state } = workbench
const methods: Draft['method'][] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
const tab = ref<Tab>(props.initial)
const method = ref<Draft['method']>('GET'),
  url = ref(''),
  headers = ref(''),
  body = ref('')
const busy = ref(false),
  message = ref('')
const info = ref<DebugResult>({}),
  response = ref<DebugResult>()
const match = ref(props.row?.url.split('?')[0] ?? ''),
  stage = ref<'request' | 'response'>('request'),
  edits = ref<Record<string, string>>({})
const address = ref(state.value?.addresses[0]?.ip ?? ''),
  picker = ref<HTMLInputElement>()
const pretty = (s?: string) => {
  try {
    return JSON.stringify(JSON.parse(s || ''), null, 2)
  } catch {
    return s
  }
}
const call = async (cmd: DebugCommand) => {
  const result = await window.wavelock.debug(cmd)
  if (result.success) return result.data
  message.value = result.message
}
let revision = 0
const pages = ref<PageState[]>([])
const pageId = ref('')
const showDom = ref(false)
const logFilter = ref('')
const page = computed(() => pages.value.find((item) => item.id === pageId.value))
const logs = computed(() =>
  page.value?.entries.filter((item) => item.text.includes(logFilter.value)).reverse()
)
const refreshPages = async (highlight?: number, clear?: boolean) => {
  const current = ++revision
  const snapshot = await call({ kind: 'pages', id: pageId.value || undefined, highlight, clear })
  if (current !== revision || !snapshot?.pages) return
  pages.value = snapshot.pages
  if (!page.value) {
    pageId.value = pages.value[0]?.id ?? ''
    showDom.value = !pages.value[0]?.log
  }
}
const selectPage = () => {
  showDom.value = !page.value?.log
  logFilter.value = ''
  void refreshPages()
}
const refresh = async () => {
  if (tab.value === 'pages') await refreshPages()
  if (tab.value === 'pause' || tab.value === 'lan') info.value = (await call({ kind: 'state' })) ?? {}
}
const choose = (key: Tab) => {
  tab.value = key
  message.value = ''
  void refresh()
}
const fill = async () => {
  if (!props.row) return
  const result = await window.wavelock.detail(props.row.id, 'request')
  if (!result.success) {
    message.value = result.message
    return
  }
  method.value = methods.find((m) => m === props.row?.method) ?? 'GET'
  url.value = props.row.url
  headers.value = Object.entries(result.data.requestHeaders)
    .filter(([k]) => !/^(host|proxy-|sec-|connection|content-length|transfer-encoding)/i.test(k))
    .map(([k, v]) => k + ': ' + v)
    .join('\n')
  body.value = result.data.requestPreview ? '' : result.data.requestBody
}
const send = async () => {
  const pairs = headers.value
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const i = line.indexOf(':')
      return [line.slice(0, i).trim(), line.slice(i + 1).trim()]
    })
  if (headers.value.split('\n').some((l) => l.trim() && l.indexOf(':') < 1)) {
    message.value = '请求头每行填写名称和值，用冒号分隔。'
    return
  }
  busy.value = true
  message.value = ''
  try {
    response.value = await call({
      kind: 'compose',
      input: { url: url.value, method: method.value, headers: Object.fromEntries(pairs), body: body.value }
    })
  } finally {
    busy.value = false
  }
}
const configure = async (side: 'off' | 'request' | 'response') => {
  await call({ kind: 'break', match: match.value, stage: side })
  await refresh()
}
const release = async (id: string, abort: boolean) => {
  await call({ kind: 'release', id, abort, body: edits.value[id] })
  delete edits.value[id]
  await refresh()
}
const lan = async () => {
  message.value = ''
  await call({ kind: 'lan', address: info.value.lan ? undefined : address.value })
  await refresh()
}
const loadHar = async () => {
  const file = picker.value?.files?.[0]
  if (!file) return
  if (picker.value) picker.value.value = ''
  if (file.size > 48 * 1024 * 1024) {
    message.value = '请选择不超过 48 MiB 的 HAR'
    return
  }
  const result = await call({ kind: 'import', data: await file.text() })
  if (result) message.value = '已导入 ' + result.count + ' 条'
}
const download = async () => {
  const result = await call({ kind: 'archive', ids: props.ids })
  if (!result?.data) return
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([result.data], { type: 'application/json' }))
  link.download = 'wavelock-' + Date.now() + '.har'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
let timer: ReturnType<typeof setInterval>
onMounted(async () => {
  if (typeof window.wavelock.debug !== 'function') {
    message.value = '请重启开发版，加载新版调试服务。'
    return
  }
  timer = setInterval(refresh, 850)
  const initial = await call({ kind: 'state' })
  if (initial) {
    info.value = initial
    if (initial.match) match.value = initial.match
    if (initial.stage === 'response') stage.value = 'response'
  }
  await fill()
  await refresh()
})
onUnmounted(() => clearInterval(timer))
</script>
<style lang="less" scoped>
.debug-tools {
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 13px;
  .line,
  nav,
  button {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  nav {
    border-bottom: var(--hairline);
    padding-bottom: 10px;
    flex-wrap: wrap;
  }
  button {
    border-radius: 8px;
    min-height: 30px;
    padding: 0 10px;
    white-space: nowrap;
  }
  button:hover,
  button[aria-pressed='true'] {
    background: var(--soft);
  }
  button[aria-pressed='true'] {
    font-weight: 600;
  }
  .primary {
    background: var(--ink);
    color: white;
  }
  .primary:hover {
    background: var(--text);
  }
  .grow {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  input,
  textarea,
  select {
    border: var(--border);
    border-radius: 8px;
    padding: 8px;
    background: var(--paper);
  }
  input,
  textarea,
  pre {
    font: 12px/1.6 var(--mono);
  }
  textarea {
    resize: vertical;
    width: 100%;
    min-height: 60px;
  }
  .element {
    font: 12px var(--mono);
    text-align: left;
  }
  .packet {
    display: grid;
    min-width: 0;
    gap: 6px;
    border-top: var(--hairline);
    padding: 10px 0;
    overflow-wrap: anywhere;
  }
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    overflow: auto;
    max-height: 280px;
    background: var(--rail);
    padding: 10px;
    border-radius: 8px;
  }
  span,
  summary {
    color: var(--muted);
    font-size: 12px;
  }
  .empty,
  .qr {
    align-self: center;
    margin: 24px 0;
    color: var(--subtle);
  }
  .qr {
    width: 210px;
  }
  p {
    color: var(--muted);
  }
}
</style>
