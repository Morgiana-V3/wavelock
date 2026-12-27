<template>
  <div
    ref="root"
    class="view--network"
    :class="{
      'is-empty': !showDetail,
      'is-expanded': expanded && showDetail,
      'is-bottom': dock === 'bottom' && showDetail && !expanded,
      'is-dragging': isResizing
    }"
    :style="splitStyle"
    @keydown="onKeyDown"
  >
    <section
      class="request-panel"
      @contextmenu.self="listMenu($event)"
    >
      <header class="toolbar">
        <label class="search-field">
          <Search :size="15" />
          <input
            id="request-search"
            v-model="conditions.term"
            class="search-input"
            type="search"
            aria-label="搜索请求"
            placeholder="搜索路径、域名、方法或状态码…"
            data-tip="搜索路径、域名、方法或状态码 (Ctrl+F)"
            spellcheck="false"
          />
          <kbd
            v-if="!conditions.term"
            class="shortcut"
          >
            Ctrl F
          </kbd>
        </label>

        <select
          v-model="conditions.source"
          class="form--select source"
          aria-label="请求来源"
        >
          <option
            class="option"
            value="all"
          >
            全部来源
          </option>
          <option
            class="option"
            value="proxy"
          >
            本机代理
          </option>
          <option
            class="option"
            value="https"
          >
            已解密 HTTPS
          </option>
          <option
            class="option"
            value="managed"
          >
            调试浏览器
          </option>
          <option
            class="option"
            value="usb"
          >
            USB 手机
          </option>
          <option
            class="option"
            value="phone"
          >
            Wi-Fi 手机
          </option>
        </select>

        <div class="tool-group">
          <Tooltip
            v-if="matched.length"
            text="按命中规则筛选"
          >
            <button
              class="tool-btn"
              aria-label="按命中规则筛选"
              :aria-pressed="Boolean(hit)"
              :class="{ 'is-accent': hit }"
              @click="isChoosing = true"
            >
              <SlidersHorizontal :size="15" />
            </button>
          </Tooltip>
          <Tooltip
            v-if="marks.size"
            text="只看标记"
          >
            <button
              class="tool-btn"
              aria-label="只看标记"
              :aria-pressed="markedOnly"
              :class="{ 'is-starred': markedOnly }"
              @click="markedOnly = !markedOnly"
            >
              <Star
                :size="15"
                :fill="markedOnly ? 'currentColor' : 'none'"
              />
            </button>
          </Tooltip>
          <Tooltip text="只看错误请求">
            <button
              class="tool-btn"
              aria-label="只看错误"
              :class="{ 'is-active': conditions.hasError }"
              :aria-pressed="conditions.hasError"
              @click="conditions.hasError = !conditions.hasError"
            >
              <TriangleAlert :size="15" />
            </button>
          </Tooltip>
          <Tooltip
            v-if="isFiltered"
            text="重置全部筛选"
          >
            <button
              class="tool-btn"
              aria-label="重置筛选"
              @click="reset"
            >
              <FilterX :size="15" />
            </button>
          </Tooltip>
        </div>

        <div class="tool-group">
          <Tooltip text="构造请求、消息帧、元素检查、断点和 HAR">
            <button
              class="tool-btn with-label"
              aria-label="网络工具"
              @click="openTools(current, 'compose')"
            >
              <Wrench :size="14" />
              <span class="btn-label">网络工具</span>
            </button>
          </Tooltip>
          <button
            v-if="state?.proxy.pending"
            class="tool-btn is-active with-label"
            aria-label="查看断点"
            @click="openTools(current, 'pause')"
          >
            <PauseCircle :size="14" />
            <span>断点 {{ state.proxy.pending }}</span>
          </button>
          <Tooltip text="导出全部请求摘要">
            <button
              class="tool-btn"
              aria-label="导出摘要"
              :disabled="!requests.length"
              @click="exportKind = 'requests'"
            >
              <Download :size="15" />
            </button>
          </Tooltip>
          <Tooltip text="清空记录">
            <button
              class="tool-btn is-danger"
              aria-label="清空记录"
              :disabled="!requests.length"
              @click="run({ kind: 'clear' })"
            >
              <Trash2 :size="15" />
            </button>
          </Tooltip>
        </div>
      </header>

      <ResourceNav
        v-if="requests.length || isFiltered"
        v-model="conditions.category"
      />

      <div
        v-if="hit || host"
        class="active-chips"
      >
        <div
          v-if="hit"
          class="hit-filter"
        >
          <SlidersHorizontal :size="12" />
          <span
            class="text"
            :data-tip="hit.source"
          >
            命中规则 · {{ hit.source }}
          </span>
          <button
            class="clear-btn"
            aria-label="清除规则筛选"
            @click="hit = null"
          >
            <X :size="13" />
          </button>
        </div>
        <div
          v-if="host"
          class="hit-filter"
        >
          <Globe :size="12" />
          <span class="text">{{ host.exclude ? '隐藏域名' : '只看域名' }} · {{ host.hostname }}</span>
          <button
            class="clear-btn"
            aria-label="清除域名筛选"
            @click="host = undefined"
          >
            <X :size="13" />
          </button>
        </div>
      </div>

      <div
        v-if="visible.length"
        class="row row--head"
        @contextmenu.self="listMenu($event)"
      >
        <button
          v-for="column in columns"
          :key="column.key"
          type="button"
          class="col-btn"
          :class="[column.className, { 'is-sorted': sort?.key === column.key }]"
          data-tip="点击排序，右键查看更多选项"
          @click="toggleSort(column.key)"
          @contextmenu="listMenu($event, column)"
        >
          <span>{{ column.label }}</span>
          <span
            v-if="sort?.key === column.key"
            class="order"
          >
            {{ sort.direction === 1 ? '↑' : '↓' }}
          </span>
        </button>
      </div>

      <div
        v-if="visible.length"
        ref="list"
        class="request-list"
        aria-label="请求记录"
        @contextmenu.self="listMenu($event)"
      >
        <button
          v-for="request in visible"
          :key="request.id"
          v-memo="[
            request,
            showDetail && request.id === current?.id,
            multiple.has(request.id),
            marks.has(request.id)
          ]"
          class="row request-item"
          data-tips="row"
          :style="request.style"
          :class="{
            'is-active': showDetail && request.id === current?.id,
            'is-selected': multiple.has(request.id),
            'is-error': isFailed(request)
          }"
          :aria-pressed="(showDetail && request.id === current?.id) || multiple.has(request.id)"
          @click="pickRow($event, request)"
          @contextmenu="selectionMenu($event, request, rowMenu)"
        >
          <span
            class="method"
            :class="methodClass(request)"
          >
            {{ request.method }}
          </span>
          <span class="link">
            <Star
              v-if="marks.has(request.id)"
              :size="12"
              aria-label="已标记"
              class="star"
              fill="currentColor"
            />
            <Smartphone
              v-if="isPhoneRequest(request)"
              :size="13"
              class="src-icon"
              aria-label="手机"
            />
            <Globe
              v-if="request.source === 'managed'"
              :size="13"
              class="src-icon"
              aria-label="调试浏览器"
            />
            <LockKeyhole
              v-if="isHttpsRequest(request)"
              :size="12"
              class="https-icon"
              aria-label="已解密的 HTTPS 请求"
            />
            <span
              v-if="rowHost(request)"
              class="host"
              :data-tip="request.url"
            >
              {{ rowHost(request) }}
            </span>
            <span
              class="path"
              :data-tip="request.url"
            >
              {{ rowPath(request) }}
            </span>
            <span
              v-if="request.url.includes('?')"
              class="query"
              :data-tip="request.url"
            >
              {{ request.url.slice(request.url.indexOf('?')) }}
            </span>
            <span
              v-if="request.changes"
              class="rule is-modified"
              :data-tip="'已修改 ' + request.changes + ' 个字段'"
            >
              已改 {{ request.changes }} 项
            </span>
            <SlidersHorizontal
              v-else-if="request.rule === 'native'"
              :size="12"
              class="hit-icon"
              aria-label="已命中规则"
              :data-tip="
                request.ruleIds?.length ? '命中 ' + request.ruleIds.length + ' 条规则' : '已命中规则'
              "
            />
            <span
              v-else-if="request.rule"
              class="rule"
              :class="{ 'is-mock': request.rule === 'mock' }"
            >
              {{
                request.ruleIds?.length
                  ? request.ruleIds.length + ' 条规则'
                  : request.rule === 'mock'
                    ? '模拟响应'
                    : kinds[request.rule]
              }}
            </span>
          </span>
          <span
            class="status"
            :class="statusClass(request)"
          >
            {{ request.status ?? '…' }}
          </span>
          <span class="resource">{{ labels[request.resource] }}</span>
          <span class="size">{{ formatSize(request.sizeBytes) }}</span>
          <span
            class="duration"
            :class="durationClass(request)"
          >
            {{ request.status === null ? '…' : request.durationMs + ' ms' }}
          </span>
        </button>
      </div>

      <div
        v-else
        class="empty-state"
        @contextmenu="listMenu($event)"
      >
        <Empty
          :label="emptyTitle"
          :is-filtered="Boolean(requests.length)"
          is-small
        />
        <p class="empty-title">{{ emptyTitle }}</p>
        <p
          v-if="!requests.length"
          class="empty-desc"
        >
          {{ emptyHint }}
        </p>
        <button
          v-if="requests.length && isFiltered"
          class="reset-btn"
          @click="reset"
        >
          重置筛选条件
        </button>
      </div>

      <footer
        v-if="requests.length"
        class="summary"
        @contextmenu="listMenu($event)"
      >
        <span v-if="multiple.size">已选 {{ multiple.size }} / {{ visible.length }} 条</span>
        <span v-else>{{ visible.length }} / {{ requests.length }} 条请求</span>
        <span class="sep">·</span>
        <span>{{ formatSize(totalSize) }}</span>
        <span
          v-if="errors"
          class="error-count"
        >
          · {{ errors }} 条错误
        </span>
      </footer>
    </section>

    <div
      v-if="showDetail && !expanded"
      class="splitter"
      :class="{ 'is-horizontal': dock === 'bottom' }"
      role="separator"
      :aria-orientation="dock === 'bottom' ? 'horizontal' : 'vertical'"
      aria-label="调整请求列表与详情大小"
      data-tip="拖动调整大小，双击重置"
      @pointerdown="startResize"
      @dblclick="resetDetailSize"
    />

    <RequestDetail
      v-show="showDetail"
      v-model:expanded="expanded"
      v-model:tab="detailTab"
      :dock="dock"
      @toggle-dock="toggleDock"
      @close="detailDismissed = true"
      @pin="selected = $event"
      @frames="openTools($event, 'frames')"
      @compose="openTools($event, 'compose')"
      @breakpoint="openTools($event, 'pause')"
      :current="current"
      @create="(rule) => emit('create', rule)"
    />

    <DebugDialog
      v-if="tools"
      :initial="tools.tab"
      :row="tools.row"
      :ids="visibleIds"
      @close="tools = undefined"
    />
    <Dialog
      v-if="isChoosing"
      title="按命中规则筛选"
      @close="isChoosing = false"
    >
      <div class="matched">
        <button
          v-for="entry in matched"
          :key="entry.rule.id"
          class="match-btn"
          :aria-label="'查看命中 ' + displaySource(entry.rule)"
          @click="focusRule(entry.rule)"
        >
          <span
            class="address"
            :data-tip="displaySource(entry.rule)"
          >
            {{ displaySource(entry.rule) }}
          </span>
          <span class="count">{{ entry.count }} 次</span>
        </button>
      </div>
    </Dialog>
    <ConfirmDialog
      v-if="clearing"
      title="清空全部请求记录？"
      action="确认清空"
      :is-busy="workbench.isBusy.value"
      @close="clearing = false"
      @confirm="clearRecords"
    >
      当前 {{ requests.length }} 条记录和标记将被清除，包括筛选后隐藏的请求。
    </ConfirmDialog>
    <RuleCheck
      v-if="checking"
      :request="checking"
      @close="checking = undefined"
      @edit="editChecked"
    />
  </div>
</template>
<script lang="ts" setup>
/** 高扫描性网络请求面板：内联类型筛选、点击表头排序、键盘上下浏览、可拖拽与可切换停靠方向的详情面板。 */
import type { Navigation } from '@/module/mcp'
import { computed, nextTick, ref, watch } from 'vue'
import {
  Download,
  FilterX,
  Globe,
  LockKeyhole,
  PauseCircle,
  Search,
  SlidersHorizontal,
  Smartphone,
  Star,
  Trash2,
  TriangleAlert,
  Wrench,
  X
} from 'lucide-vue-next'
import { useRequestSelection } from '@/renderer/hook/use-request-selection'
import DebugDialog from './DebugDialog.vue'
import { useRequestMenu } from '@/renderer/hook/use-request-menu'
import { columns, type Column } from '@/renderer/tool/request-table'
import RuleCheck from './RuleCheck.vue'
import ConfirmDialog from '@/renderer/component/ConfirmDialog.vue'
import Dialog from '@/renderer/component/Dialog.vue'
import Empty from '@/renderer/component/Empty.vue'
import Tooltip from '@/renderer/component/Tooltip.vue'
import { workbench } from '@/renderer/store/workbench'
import {
  createConditions,
  formatSize,
  isFailed,
  isHttpsRequest,
  isPhoneRequest,
  labels,
  selectRequests
} from '@/renderer/tool/traffic'
import type { Traffic } from '@/type/traffic'
import { displaySource, kinds, type Rule } from '@/module/rule'
import RequestDetail from './RequestDetail.vue'
import ResourceNav from './ResourceNav.vue'

defineProps<{ isCompact: boolean }>()

const emit = defineEmits<{ create: [rule: Rule]; locate: [id: string] }>()
const { state, requests, rules, run, exportKind } = workbench

const DOCK_KEY = 'wavelock.detailDock'
const SIZE_KEY = 'wavelock.detailRatio'

const readDock = (): 'right' | 'bottom' => {
  try {
    return localStorage.getItem(DOCK_KEY) === 'bottom' ? 'bottom' : 'right'
  } catch {
    return 'right'
  }
}
const readDetailRatio = () => {
  try {
    const raw = Number(localStorage.getItem(SIZE_KEY))
    if (Number.isFinite(raw) && raw >= 24 && raw <= 68) return raw
  } catch {
    // 忽略存储限制
  }
  return 44
}

const root = ref<HTMLElement>()
const dock = ref<'right' | 'bottom'>(readDock())
const detailRatio = ref(readDetailRatio())
const isResizing = ref(false)
const detailDismissed = ref(false)

const toggleDock = () => {
  dock.value = dock.value === 'right' ? 'bottom' : 'right'
  try {
    localStorage.setItem(DOCK_KEY, dock.value)
  } catch {
    // 忽略存储限制
  }
}

const startResize = (event: PointerEvent) => {
  const container = root.value
  if (!container) return
  event.preventDefault()
  const rect = container.getBoundingClientRect()
  isResizing.value = true
  const onMove = (move: PointerEvent) => {
    const ratio =
      dock.value === 'bottom'
        ? ((rect.bottom - move.clientY) / rect.height) * 100
        : ((rect.right - move.clientX) / rect.width) * 100
    detailRatio.value = Math.min(68, Math.max(24, Math.round(ratio * 10) / 10))
  }
  const onUp = () => {
    isResizing.value = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    try {
      localStorage.setItem(SIZE_KEY, String(detailRatio.value))
    } catch {
      // 忽略存储限制
    }
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

const resetDetailSize = () => {
  detailRatio.value = 44
  try {
    localStorage.setItem(SIZE_KEY, '44')
  } catch {
    // 忽略存储限制
  }
}

const splitStyle = computed(() => {
  if (!showDetail.value || expanded.value) return undefined
  return { '--detail-ratio': detailRatio.value + '%' }
})

const rowHost = (request: Traffic) => {
  const url = URL.parse(request.url)
  if (!url || request.method === 'CONNECT') return ''
  return url.host
}

const rowPath = (request: Traffic) => {
  const url = URL.parse(request.url)
  if (!url) return request.url
  if (request.method === 'CONNECT') return url.hostname + ':' + (url.port || '443')
  return url.pathname
}

const methodClass = (request: Traffic) => {
  const m = request.method.toUpperCase()
  if (request.status === 101 || request.resource === 'ws') return 'm-ws'
  if (m === 'GET' || m === 'HEAD') return 'm-get'
  if (m === 'POST') return 'm-post'
  if (m === 'PUT' || m === 'PATCH') return 'm-put'
  if (m === 'DELETE') return 'm-delete'
  if (m === 'CONNECT') return 'm-connect'
  return 'm-other'
}

const statusClass = (request: Traffic) => {
  if (request.status === null) return 's-pending'
  if (request.status === 101) return 's-ws'
  if (request.status === 0 || request.status >= 500) return 's-5xx'
  if (request.status >= 400) return 's-4xx'
  if (request.status >= 300) return 's-3xx'
  if (request.status >= 200) return 's-2xx'
  return ''
}

const durationClass = (request: Traffic) => {
  if (request.status === null) return ''
  if (request.durationMs >= 2000) return 'is-very-slow'
  if (request.durationMs >= 500) return 'is-slow'
  return ''
}

type ToolTab = 'compose' | 'frames' | 'pause' | 'har' | 'lan'
const tools = ref<{ tab: ToolTab; row?: Traffic }>()
const openTools = (row: Traffic | undefined, tab: ToolTab) => {
  tools.value = { row, tab }
}
const conditions = ref(createConditions())
const selected = ref('')
const expanded = ref(false)
const detailTab = ref<NonNullable<Navigation['detailTab']>>('overview')
const hit = ref<{ id: string; source: string } | null>(null)
const isChoosing = ref(false)
const matched = computed(() => {
  const counts = new Map<string, number>()
  for (const row of requests.value) {
    for (const id of row.ruleIds ?? (row.ruleId ? [row.ruleId] : []))
      counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return rules.value
    .filter((rule) => counts.has(rule.id))
    .map((rule) => ({ rule, count: counts.get(rule.id) }))
})
const isFiltered = computed(() => {
  const { source, term, hasError, category } = conditions.value
  return Boolean(
    extraFilters.value || hit.value || term || hasError || source !== 'all' || category !== 'all'
  )
})
const reset = () => {
  clearSelection()
  clearFilters()
  hit.value = null
  conditions.value = createConditions()
}
const focusRule = (rule: Rule) => {
  reset()
  selected.value = ''
  hit.value = { id: rule.id, source: displaySource(rule) }
  isChoosing.value = false
}
watch(
  () => state.value?.activeId,
  () => (hit.value = null)
)
const {
  marks,
  markedOnly,
  host,
  sort,
  checking,
  clearing,
  extraFilters,
  clearFilters,
  filterRows,
  clearRecords,
  listMenu,
  rowMenu
} = useRequestMenu({
  debug: openTools,
  conditions: () => conditions.value,
  filtered: () => isFiltered.value,
  reset,
  focusRule,
  select: (id) => {
    selected.value = id
    detailDismissed.value = false
  },
  show: (tab, expand = false) => {
    detailTab.value = tab
    expanded.value = expand
    detailDismissed.value = false
  },
  edit: (rule) => emit('create', rule),
  locate: (id) => emit('locate', id)
})

const toggleSort = (key: Column['key']) => {
  if (sort.value?.key !== key) {
    sort.value = { key, direction: key === 'durationMs' || key === 'sizeBytes' ? -1 : 1 }
    return
  }
  if (sort.value.direction === 1) {
    sort.value = { key, direction: -1 }
    return
  }
  sort.value = undefined
}

const editChecked = (rule: Rule) => {
  checking.value = undefined
  emit('create', rule)
}
const visible = computed(() => {
  const list = selectRequests(requests.value, conditions.value, state.value?.https.startedAt)
  const id = hit.value?.id
  return filterRows(id ? list.filter((item) => item.ruleId === id || item.ruleIds?.includes(id)) : list)
})
const visibleIds = computed(() => visible.value.map((item) => item.id))
const { multiple, selectRow, selectionMenu, clearSelection } = useRequestSelection(visible, selected, marks)

const pickRow = (event: MouseEvent, request: Traffic) => {
  detailDismissed.value = false
  selectRow(event, request)
}

const onKeyDown = (event: KeyboardEvent) => {
  if (event.key === 'Escape') {
    if (expanded.value) expanded.value = false
    else clearSelection()
    return
  }
  if (
    event.target instanceof HTMLInputElement ||
    event.target instanceof HTMLTextAreaElement ||
    event.target instanceof HTMLSelectElement
  )
    return
  if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && visible.value.length) {
    event.preventDefault()
    const index = visible.value.findIndex((item) => item.id === current.value?.id)
    const nextIndex =
      index < 0
        ? 0
        : event.key === 'ArrowDown'
          ? Math.min(visible.value.length - 1, index + 1)
          : Math.max(0, index - 1)
    selected.value = visible.value[nextIndex].id
    detailDismissed.value = false
    void nextTick(() => {
      list.value?.querySelector('.request-item.is-active')?.scrollIntoView({ block: 'nearest' })
    })
  }
}

const current = computed(
  () =>
    visible.value.find((request) => request.id === selected.value) ??
    visible.value.find((request) => request.resource === 'api') ??
    visible.value[0]
)
const showDetail = computed(() => Boolean(current.value && !detailDismissed.value))

watch(
  () => requests.value.length,
  (len, prev) => {
    if (prev === 0 && len > 0) detailDismissed.value = false
  }
)
watch(
  () => current.value?.id,
  () => {
    expanded.value = false
  }
)
watch(
  () => workbench.tab.value,
  () => {
    expanded.value = false
  }
)
const summaryRows = computed(() =>
  multiple.value.size ? visible.value.filter((row) => multiple.value.has(row.id)) : visible.value
)
const totalSize = computed(() => summaryRows.value.reduce((sum, request) => sum + request.sizeBytes, 0))
const errors = computed(() => summaryRows.value.filter(isFailed).length)
const emptyTitle = computed(() => {
  if (requests.value.length) return '没有符合条件的请求'
  if (state.value?.isPaused) return '已暂停记录'
  if (!state.value?.proxy.isRunning) return '代理还没有启动'
  return '等待新请求'
})
const emptyHint = computed(() => {
  if (state.value?.isPaused) return '点击右上角「继续记录」后会记录新请求。暂停期间规则仍然生效。'
  if (!state.value?.proxy.isRunning) return '打开侧栏的环境开关和「系统代理」，或直接使用「调试浏览器」。'
  const { isRecordingAll } = state.value?.proxy ?? {}
  if (state.value?.usb && isRecordingAll)
    return '手机的请求都会经过 WAVELOCK。在手机上打开网页或 App，请求就会显示在这里。'
  const hasRoute = rules.value.some((rule) => rule.isEnabled) || state.value?.https.activeSites.length
  if (!hasRoute && !isRecordingAll)
    return '现在只记录相关请求，但这个环境没有启用的规则。请添加规则，或把记录范围改为「记录全部请求」。'
  return '在浏览器刷新页面，请求就会显示在这里。'
})
const list = ref<HTMLElement>()
const navigate = async (input: Navigation) => {
  const rule = rules.value.find((item) => item.id === input.ruleId)
  if (input.ruleId && !rule) return false
  const next = {
    term: input.search ?? '',
    source: input.source ?? 'all',
    category: input.resource ?? 'all',
    hasError: input.errorsOnly ?? false
  }
  if (input.requestId) {
    const filtered = selectRequests(requests.value, next, state.value?.https.startedAt)
    if (
      !filtered.some(
        (item) =>
          item.id === input.requestId && (!rule || item.ruleId === rule.id || item.ruleIds?.includes(rule.id))
      )
    )
      return false
  }
  expanded.value = false
  detailDismissed.value = false
  clearSelection()
  clearFilters()
  conditions.value = next
  hit.value = rule ? { id: rule.id, source: displaySource(rule) } : null
  selected.value = input.requestId ?? ''
  if (input.detailTab) detailTab.value = input.detailTab
  await nextTick()
  if (input.detailTab || input.expanded) {
    if (!current.value) return false
    selected.value = current.value.id
    expanded.value = input.expanded === true
    await nextTick()
  }
  list.value?.querySelector('.request-item.is-active')?.scrollIntoView({ block: 'nearest' })
  return true
}
defineExpose({ navigate, current, detailTab, expanded, visibleIds })
</script>
<style lang="less" scoped>
.view--network {
  display: flex;
  flex-direction: row;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;

  &.is-dragging {
    user-select: none;
    cursor: col-resize;
    &.is-bottom {
      cursor: row-resize;
    }
  }

  &.is-bottom {
    flex-direction: column;
  }

  &.is-expanded .request-panel {
    display: none;
  }

  .request-panel {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    container-type: inline-size;
  }

  > :deep(.view--request-detail) {
    flex: 0 0 var(--detail-ratio, 44%);
    min-width: 300px;
  }

  &.is-bottom > :deep(.view--request-detail) {
    flex: 0 0 var(--detail-ratio, 44%);
    min-width: 0;
    min-height: 200px;
  }

  &.is-expanded > :deep(.view--request-detail) {
    flex: 1 1 auto;
    min-width: 0;
  }

  .splitter {
    position: relative;
    z-index: 1;
    flex: 0 0 1px;
    background: var(--line);
    cursor: col-resize;

    // 分隔线只有 1px，用透明区域扩大可拖动范围。
    &::after {
      position: absolute;
      inset: 0 -4px;
      content: '';
    }

    &:hover::after {
      background: linear-gradient(var(--accent), var(--accent)) center / 2px 100% no-repeat;
    }

    &.is-horizontal {
      cursor: row-resize;

      &::after {
        inset: -4px 0;
      }

      &:hover::after {
        background-size: 100% 2px;
      }
    }
  }

  .star,
  .toolbar .tool-btn.is-starred {
    color: var(--warning);
    flex: none;
  }

  .matched {
    display: grid;
    gap: 4px;
    .match-btn {
      .action();
      justify-content: space-between;
      min-width: 0;
    }
    .address {
      .ellipsis();
      font: 13px/20px var(--mono);
    }
    .count {
      color: var(--muted);
    }
  }

  .active-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 0 12px 8px;
  }

  .hit-filter {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    padding: 2px 6px 2px 10px;
    border: 1px solid var(--accent-border);
    border-radius: 99px;
    background: var(--accent-soft);
    font: 500 12px/18px var(--body);
    color: var(--accent-ink);
    .text {
      .ellipsis();
    }
    .clear-btn {
      .icon-btn();
      width: 20px;
      min-height: 20px;
      border-radius: 50%;
      color: inherit;
    }
  }

  .toolbar {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: var(--tool-bar);
    padding: 8px 12px;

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

      &::-webkit-search-cancel-button {
        cursor: pointer;
      }
    }

    .shortcut {
      .shortcut-key();
    }

    .source {
      flex-shrink: 0;
      height: 30px;
      padding: 0 8px;
      border-radius: 6px;
      font-size: 13px;
      color: var(--text);
      field-sizing: content;

      &:hover,
      &:open {
        background: var(--hover);
      }
    }

    .tool-group {
      display: inline-flex;
      align-items: center;
      gap: 2px;
    }

    .tool-btn {
      .icon-btn();

      &.with-label {
        width: auto;
        padding: 0 9px;
      }

      &.is-accent {
        background: var(--accent-soft);
        color: var(--accent-ink);
      }

      &.is-active {
        background: var(--alert);
        color: var(--danger);
      }

      &.is-danger:hover:enabled {
        background: var(--alert);
        color: var(--danger);
      }
    }
  }

  .row {
    display: grid;
    align-items: center;
    gap: 9px;
    grid-template-columns: 54px minmax(0, 1fr) 40px 40px 62px 62px;
    flex-shrink: 0;
    width: 100%;
    padding: 6px 12px 6px 16px;
    font: 12px/20px var(--mono);
    font-variant-numeric: tabular-nums;
    text-align: left;

    .size,
    .duration {
      text-align: right;
      white-space: nowrap;
    }

    &--head {
      padding-block: 6px;
      padding-right: 20px;
      border-top: var(--hairline);
      border-bottom: var(--hairline);
      user-select: none;

      .col-btn {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        min-width: 0;
        font: 500 12px/18px var(--body);
        color: var(--muted);
        white-space: nowrap;
        transition: color var(--speed);

        &:hover {
          color: var(--ink);
        }

        &.is-sorted {
          color: var(--ink);
        }

        &.size,
        &.duration {
          justify-content: flex-end;
        }
      }

      .order {
        font-size: 11px;
      }
    }
  }

  .request-list {
    flex: 1;
    min-height: 0;
    overflow: auto;
    scrollbar-gutter: stable;
  }

  .request-item {
    // 不加渐变：新请求不断推动列表时，鼠标下的行会让渐变每帧都在运行。
    color: var(--text);

    &:hover {
      background: var(--rail);
    }

    &.is-selected {
      background: var(--soft);
    }

    &.is-active {
      background: var(--accent-soft);
      color: var(--ink);
    }

    &:focus-visible {
      outline-offset: -2px;
    }

    .method {
      overflow: hidden;
      font: 600 12px/20px var(--mono);
      color: var(--muted);

      &.m-get {
        color: var(--muted);
      }
      &.m-post {
        color: var(--ink);
      }
      &.m-put {
        color: var(--warning);
      }
      &.m-delete {
        color: var(--danger);
      }
      &.m-ws,
      &.m-connect {
        color: var(--violet);
      }
    }

    .link {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }

    .src-icon {
      color: var(--muted);
      flex: none;
    }

    .https-icon {
      color: var(--recording);
      flex: none;
    }

    .host {
      // 查询参数只占剩余空间；仍不够时压缩域名，路径超过上限才省略。
      flex: 0 1 auto;
      .ellipsis();
      color: var(--muted);
      font-size: 12px;
    }

    .path {
      flex: none;
      max-width: calc(100% - 110px);
      .ellipsis();
      color: var(--ink);
      font-weight: 500;
    }

    .query {
      flex: 1 1 0;
      .ellipsis();
      color: var(--subtle);
      margin-left: -4px;
    }

    .hit-icon {
      margin-left: auto;
      color: var(--subtle);
      flex: none;
    }

    .rule {
      .label-tag();
      padding: 0 6px;
      margin-left: auto;
      font-weight: 400;
      color: var(--muted);

      &.is-mock {
        background: var(--violet-soft);
        color: var(--violet);
      }

      &.is-modified {
        background: var(--warning-soft);
        color: var(--warning);
      }
    }

    .status {
      font: 600 12px/20px var(--mono);
      color: var(--muted);

      &.s-2xx {
        color: var(--recording);
      }
      &.s-3xx {
        color: var(--accent-ink);
      }
      &.s-4xx {
        color: var(--warning);
      }
      &.s-5xx {
        color: var(--danger);
      }
      &.s-ws {
        color: var(--violet);
      }
    }

    .resource,
    .duration,
    .size {
      font: 12px/20px var(--body);
      font-variant-numeric: tabular-nums;
      color: var(--muted);
    }

    .duration {
      &.is-slow {
        color: var(--warning);
        font-weight: 500;
      }
      &.is-very-slow {
        color: var(--danger);
        font-weight: 600;
      }
    }
  }

  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    flex: 1;
    gap: 8px;
    padding: 32px 24px;
    text-align: center;

    :deep(.component--empty) {
      flex: none;
      min-height: 44px;
    }

    .empty-title {
      font: 600 15px/1.4 var(--body);
      color: var(--ink);
    }

    .empty-desc {
      max-width: 360px;
      font: 13px/1.65 var(--body);
      color: var(--muted);
    }

    .reset-btn {
      .secondary();
      margin-top: 6px;
      min-height: 30px;
    }
  }

  .summary {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 16px;
    border-top: var(--hairline);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--muted);

    .sep {
      opacity: 0.45;
    }

    .error-count {
      color: var(--danger);
      font-weight: 500;
    }
  }

  @container (max-width: 580px) {
    .row {
      gap: 6px;
      grid-template-columns: 56px minmax(0, 1fr) 44px 40px 56px;
      padding-left: 10px;

      .size {
        display: none;
      }
    }

    .toolbar {
      padding-inline: 10px;

      .shortcut,
      .btn-label {
        display: none;
      }
    }
  }

  @container (max-width: 455px) {
    .toolbar {
      flex-wrap: wrap;
      justify-content: flex-end;
      row-gap: 6px;
      .search-field {
        flex: 1 0 100%;
      }
      .source {
        margin-right: auto;
      }
    }

    .row {
      grid-template-columns: 54px minmax(0, 1fr) 42px 54px;
      .resource {
        display: none;
      }
      .path {
        max-width: calc(100% - 60px);
      }
      // 宽度不够时，规则标签缩成圆点，把位置让给路径。
      .rule {
        width: 6px;
        height: 6px;
        min-height: 0;
        padding: 0;
        border-radius: 50%;
        background: currentColor;
        font-size: 0;

        &.is-mock,
        &.is-modified {
          background: currentColor;
        }
      }
    }
  }

  @container (max-width: 375px) {
    .row {
      grid-template-columns: 52px minmax(0, 1fr) 40px;
      .duration {
        display: none;
      }
    }
  }
}
</style>
