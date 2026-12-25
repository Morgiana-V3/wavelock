<template>
  <div
    class="view--network"
    :class="{ 'is-empty': !current, 'is-expanded': expanded && current }"
    @keydown.esc="escapeSelection"
  >
    <section
      class="request-panel"
      @contextmenu.self="listMenu($event)"
    >
      <header class="toolbar">
        <label class="search-field">
          <Search :size="17" />
          <input
            id="request-search"
            v-model="conditions.term"
            class="search-input"
            type="search"
            aria-label="搜索请求"
            placeholder="搜索请求"
            data-tip="搜索路径、方法或状态码 (Ctrl + F)"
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
            {{ state?.https.isEnabled ? '本次 HTTPS' : 'HTTPS 调试' }}
          </option>
          <option
            class="option"
            value="desktop"
          >
            独立窗口
          </option>
          <option
            class="option"
            value="phone"
          >
            手机
          </option>
          <option
            class="option"
            value="managed"
          >
            托管浏览器
          </option>
        </select>
        <Tooltip
          v-if="matched.length"
          text="按命中规则筛选"
        >
          <button
            class="tool-btn"
            aria-label="按命中规则筛选"
            :aria-pressed="Boolean(hit)"
            :class="{ 'is-active': hit }"
            @click="isChoosing = true"
          >
            <SlidersHorizontal :size="16" />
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
              :size="16"
              :fill="markedOnly ? 'currentColor' : 'none'"
            />
          </button>
        </Tooltip>
        <Tooltip text="只看错误">
          <button
            class="tool-btn"
            aria-label="只看错误"
            :class="{ 'is-active': conditions.hasError }"
            :aria-pressed="conditions.hasError"
            @click="conditions.hasError = !conditions.hasError"
          >
            <TriangleAlert :size="16" />
          </button>
        </Tooltip>
        <Tooltip
          v-if="isFiltered"
          text="重置筛选"
        >
          <button
            class="tool-btn"
            aria-label="重置筛选"
            @click="reset"
          >
            <FilterX :size="16" />
          </button>
        </Tooltip>
        <Tooltip text="构造请求、消息帧、断点、HAR 和手机代理">
          <button
            class="tool-btn"
            aria-label="网络工具"
            @click="openTools(current, 'compose')"
          >
            <SendHorizontal :size="16" />
          </button>
        </Tooltip>
        <button
          v-if="state?.proxy.pending"
          class="tool-btn"
          aria-label="查看断点"
          @click="openTools(current, 'pause')"
        >
          <PauseCircle :size="16" />
          {{ state.proxy.pending }}
        </button>
        <Tooltip text="导出全部请求摘要">
          <button
            class="tool-btn"
            aria-label="导出摘要"
            :disabled="!requests.length"
            @click="exportKind = 'requests'"
          >
            <Download :size="16" />
          </button>
        </Tooltip>
        <Tooltip text="清空记录">
          <button
            class="tool-btn"
            aria-label="清空记录"
            :disabled="!requests.length"
            @click="run({ kind: 'clear' })"
          >
            <Trash2 :size="16" />
          </button>
        </Tooltip>
      </header>
      <Teleport
        defer
        to="#request-filters"
        :disabled="isCompact"
      >
        <ResourceNav
          v-if="requests.length || isFiltered"
          v-model="conditions.category"
          :is-compact="isCompact"
        />
      </Teleport>
      <div
        v-if="hit"
        class="hit-filter"
      >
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
          <X :size="14" />
        </button>
      </div>
      <div
        v-if="host"
        class="hit-filter"
      >
        <span class="text">{{ host.exclude ? '隐藏' : '只看' }} · {{ host.hostname }}</span>
        <button
          class="clear-btn"
          aria-label="清除域名筛选"
          @click="host = undefined"
        >
          <X :size="14" />
        </button>
      </div>
      <div
        v-if="visible.length"
        class="row row--head"
        @contextmenu.self="listMenu($event)"
      >
        <span
          v-for="column in columns"
          :key="column.key"
          :class="[column.className, { 'is-sorted': sort?.key === column.key }]"
          data-tip="右键排序"
          @contextmenu="listMenu($event, column)"
        >
          {{ column.label }}
          <span
            v-if="sort?.key === column.key"
            class="order"
          >
            {{ sort.direction === 1 ? '↑' : '↓' }}
          </span>
        </span>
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
          class="row request-item"
          :style="request.style"
          :class="{
            'is-active': request.id === current?.id,
            'is-selected': multiple.has(request.id),
            'is-error': isFailed(request)
          }"
          :aria-pressed="request.id === current?.id || multiple.has(request.id)"
          @click="selectRow($event, request)"
          @contextmenu="selectionMenu($event, request, rowMenu)"
        >
          <span
            class="method"
            :class="{ 'is-write': request.method !== 'GET' }"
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
              v-if="request.source === 'phone'"
              :size="14"
              aria-label="手机"
            />
            <Globe
              v-if="request.source === 'managed'"
              :size="13"
              aria-label="托管浏览器"
            />
            <LockKeyhole
              v-if="isHttpsRequest(request)"
              :size="13"
              aria-label="HTTPS 调试请求"
            />
            <span
              class="path"
              :data-tip="request.url"
            >
              {{ rowTitle(request) }}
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
              class="rule"
              :data-tip="'已修改 ' + request.changes + ' 个字段'"
            >
              已改 {{ request.changes }} 项
            </span>
            <SlidersHorizontal
              v-else-if="request.rule === 'native'"
              :size="13"
              class="hit-icon"
              aria-label="已命中规则"
              :data-tip="
                request.ruleIds?.length ? '命中 ' + request.ruleIds.length + ' 条规则' : '已命中规则'
              "
            />
            <span
              v-else-if="request.rule"
              class="rule"
            >
              {{
                request.ruleIds?.length
                  ? request.ruleIds.length + ' 条规则'
                  : request.rule === 'mock'
                    ? 'Mock'
                    : kinds[request.rule]
              }}
            </span>
          </span>
          <span class="status">{{ request.status ?? '…' }}</span>
          <span class="resource">{{ labels[request.resource] }}</span>
          <span class="size">{{ formatSize(request.sizeBytes) }}</span>
          <span class="duration">{{ request.status === null ? '…' : request.durationMs + ' ms' }}</span>
        </button>
      </div>
      <Empty
        v-else
        :label="emptyTitle"
        @contextmenu="listMenu($event)"
        :is-filtered="Boolean(requests.length)"
      />
      <footer
        v-if="requests.length"
        class="summary"
        @contextmenu="listMenu($event)"
      >
        <span v-if="multiple.size">已选 {{ multiple.size }} / {{ visible.length }} 条</span>
        <span v-else>{{ visible.length }} / {{ requests.length }} 条请求</span>
        <span>{{ formatSize(totalSize) }}</span>
        <span
          v-if="errors"
          class="error-count"
        >
          {{ errors }} 条错误
        </span>
        <span class="scope">
          <ShieldCheck :size="15" />
          {{ scope }}
        </span>
      </footer>
    </section>
    <DebugDialog
      v-if="tools"
      :initial="tools.tab"
      :row="tools.row"
      :ids="visible.map((item) => item.id)"
      @close="tools = undefined"
    />
    <Dialog
      v-if="isChoosing"
      title="命中规则"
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
    <RequestDetail
      v-show="current"
      v-model:expanded="expanded"
      v-model:tab="detailTab"
      @pin="selected = $event"
      @frames="openTools($event, 'frames')"
      :current="current"
      @create="(rule) => emit('create', rule)"
    />
  </div>
</template>
<script lang="ts" setup>
/** 按本次窗口和配对手机汇总请求，可联合筛选、选择和查看。 */
import type { Navigation } from '@/module/mcp'
import { computed, nextTick, ref, watch } from 'vue'
import {
  Star,
  FilterX,
  SlidersHorizontal,
  LockKeyhole,
  Download,
  Search,
  ShieldCheck,
  Smartphone,
  Globe,
  Trash2,
  TriangleAlert,
  X
} from 'lucide-vue-next'
import { useRequestSelection } from '@/renderer/hook/use-request-selection'
import { SendHorizontal, PauseCircle } from 'lucide-vue-next'
import DebugDialog from './DebugDialog.vue'
import { useRequestMenu } from '@/renderer/hook/use-request-menu'
import { columns } from '@/renderer/tool/request-table'
import RuleCheck from './RuleCheck.vue'
import ConfirmDialog from '@/renderer/component/ConfirmDialog.vue'
import Dialog from '@/renderer/component/Dialog.vue'
import Empty from '@/renderer/component/Empty.vue'
import Tooltip from '@/renderer/component/Tooltip.vue'
import { workbench } from '@/renderer/store/workbench'
import {
  createConditions,
  isHttpsRequest,
  labels,
  selectRequests,
  isFailed,
  formatSize
} from '@/renderer/tool/traffic'
import type { Traffic } from '@/type/traffic'
import { displaySource, kinds, type Rule } from '@/module/rule'
import RequestDetail from './RequestDetail.vue'
import ResourceNav from './ResourceNav.vue'

defineProps<{ isCompact: boolean }>()

const emit = defineEmits<{ create: [rule: Rule]; locate: [id: string] }>()
const { state, requests, rules, run, exportKind } = workbench
const scope = computed(() => {
  if (state.value?.isPaused) return '已暂停'
  if (state.value?.proxy.isRunning && state.value.target) return '代理和独立窗口'
  if (state.value?.https.isEnabled && !state.value.proxy.isRecordingAll) return '规则和调试站点'
  if (state.value?.proxy.isRunning) return state.value.proxy.isRecordingAll ? '全部代理请求' : '只记录命中'
  return state.value?.target ? '同源和匹配规则' : '等待接入'
})
const rowTitle = (request: Traffic) => {
  const url = URL.parse(request.url)
  if (!url) return request.url
  if (request.method === 'CONNECT') return url.hostname + ':' + (url.port || '443')
  if (request.source === 'proxy' || url.origin !== URL.parse(state.value?.target?.url ?? '')?.origin)
    return url.host + url.pathname
  return url.pathname
}
type ToolTab = 'compose' | 'frames' | 'pause' | 'har' | 'lan'
const tools = ref<{ tab: ToolTab; row?: import('@/type/traffic').Traffic }>()
const openTools = (row: import('@/type/traffic').Traffic | undefined, tab: ToolTab) => {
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
  },
  show: (tab, expand = false) => {
    detailTab.value = tab
    expanded.value = expand
  },
  edit: (rule) => emit('create', rule),
  locate: (id) => emit('locate', id)
})
const editChecked = (rule: Rule) => {
  checking.value = undefined
  emit('create', rule)
}
const visible = computed(() => {
  const list = selectRequests(requests.value, conditions.value, state.value?.https.startedAt)
  const id = hit.value?.id
  return filterRows(id ? list.filter((item) => item.ruleId === id || item.ruleIds?.includes(id)) : list)
})
const { multiple, selectRow, selectionMenu, clearSelection } = useRequestSelection(visible, selected, marks)
const escapeSelection = () => {
  if (expanded.value) expanded.value = false
  else clearSelection()
}
const current = computed(
  () =>
    visible.value.find((request) => request.id === selected.value) ??
    visible.value.find((request) => request.resource === 'api') ??
    visible.value[0]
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
  if (!state.value?.target && !state.value?.proxy.isRunning) return '还没有接入调试目标'
  return '等待目标发出请求'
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
defineExpose({ navigate, current, detailTab, expanded })
</script>
<style lang="less" scoped>
.view--network {
  display: grid;
  grid-template-columns: minmax(0, 1.34fr) minmax(310px, 1fr);
  flex: 1;
  min-width: 0;
  min-height: 0;

  &.is-expanded .request-panel {
    display: none;
  }
  &.is-empty,
  &.is-expanded {
    grid-template-columns: minmax(0, 1fr);
  }

  .request-panel {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    container-type: inline-size;
  }

  .star,
  .toolbar .tool-btn.is-starred {
    color: #a76a00;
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
  .hit-filter {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 3px 8px 3px 12px;
    margin: 0 14px 10px;
    border-radius: 8px;
    background: var(--soft);
    font: 12px/18px var(--body);
    color: var(--text);
    .text {
      .ellipsis();
    }
    .clear-btn {
      .icon-btn();
      width: 24px;
      min-height: 24px;
    }
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 14px 13px 14px 18px;

    .search-field {
      display: flex;
      align-items: center;
      gap: 8px;
      flex: 1;
      min-width: 0;
      height: 34px;
      padding: 0 9px 0 11px;
      margin-right: 4px;
      border: 1px solid transparent;
      border-radius: 9px;
      background: var(--soft);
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
      padding: 0 5px;
      border: var(--border);
      border-radius: 5px;
      background: var(--paper);
      font: 11px/18px var(--body);
      white-space: nowrap;
    }

    .source {
      flex-shrink: 0;
      padding: 7px 8px;
      border-radius: 8px;
      font-size: 13px;
      color: var(--text);
      field-sizing: content;

      &:hover,
      &:open {
        background: var(--soft);
      }
    }

    .tool-btn {
      .icon-btn();

      &.is-active {
        background: var(--alert);
        color: var(--danger);
      }
    }
  }

  .row {
    display: grid;
    align-items: center;
    gap: 10px;
    grid-template-columns: 60px minmax(0, 1fr) 42px 42px 74px 67px;
    flex-shrink: 0;
    width: 100%;
    padding: 6px 10px 6px 20px;
    font: 13px/20px var(--mono);
    font-variant-numeric: tabular-nums;
    text-align: left;

    .size,
    .duration {
      text-align: right;
      white-space: nowrap;
    }

    &--head {
      > span {
        position: relative;
        white-space: nowrap;
      }
      .is-sorted {
        color: var(--ink);
      }
      .order {
        font-size: 10px;
        position: absolute;
        left: 26px;
        top: 0;
      }
      .address .order {
        left: 50px;
      }
      .size .order,
      .duration .order {
        left: auto;
        right: 26px;
      }
      padding-block: 8px;
      padding-right: 20px;
      border-bottom: var(--hairline);
      background: var(--rail);
      font: 500 12px/18px var(--body);
      color: var(--muted);
    }
  }

  .request-list {
    flex: 1;
    min-height: 0;
    overflow: auto;
    scrollbar-gutter: stable;
  }

  .request-item {
    border-bottom: 1px solid var(--soft);
    color: var(--text);

    &:hover {
      background: var(--rail);
    }

    &.is-selected {
      background: var(--soft);
      box-shadow: inset 2px 0 var(--line);
    }
    &.is-active {
      border-color: transparent;
      box-shadow: inset 2px 0 var(--muted);
      background: var(--hover);
      color: var(--ink);
    }

    &:focus-visible {
      outline-offset: -2px;
    }

    &.is-error .status {
      font-weight: 600;
      color: var(--danger);
    }

    .method {
      font-size: 12px;
      font-weight: 600;
      color: var(--muted);
    }

    .method.is-write {
      color: var(--ink);
    }

    .link {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .path {
      .ellipsis();
    }

    .query {
      .ellipsis();
      max-width: 32%;
      color: var(--subtle);
      margin-left: -6px;
    }
    .hit-icon {
      color: var(--subtle);
      flex: none;
    }
    .rule {
      .label-tag();
      padding-block: 0;
      border: var(--hairline);
      background: var(--paper);
      font-size: 11px;
    }

    .resource,
    .duration,
    .size {
      font: 12px/20px var(--body);
      font-variant-numeric: tabular-nums;
      color: var(--muted);
    }
  }

  .summary {
    display: flex;
    align-items: center;
    gap: 15px;
    padding: 10px 19px;
    border-top: var(--hairline);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--muted);

    .error-count {
      color: var(--danger);
    }

    .scope {
      display: flex;
      align-items: center;
      gap: 5px;
      margin-left: auto;
    }
  }

  @container (max-width: 565px) {
    .row {
      gap: 7px;
      grid-template-columns: 56px minmax(0, 1fr) 34px 34px 58px;
      padding-left: 14px;

      .size {
        display: none;
      }
    }

    .toolbar {
      gap: 1px;
      padding-inline: 10px;

      .shortcut {
        display: none;
      }
    }
  }

  @container (max-width: 415px) {
    .toolbar {
      flex-wrap: wrap;
      justify-content: flex-end;
      row-gap: 4px;
      padding-block: 10px;
      .search-field {
        flex: 1 0 100%;
        margin-right: 0;
      }
      .source {
        margin-right: auto;
      }
    }
  }
  @container (max-width: 445px) {
    .row {
      grid-template-columns: 54px minmax(0, 1fr) 32px 58px;

      .resource {
        display: none;
      }
    }

    .summary {
      gap: 9px;
      padding-inline: 12px;
    }
  }

  @container (max-width: 375px) {
    .row {
      grid-template-columns: 52px minmax(0, 1fr) 32px;

      .duration {
        display: none;
      }
    }

    .toolbar .search-field {
      gap: 5px;
      padding-inline: 6px;
    }

    .summary {
      flex-wrap: wrap;
    }
  }
}
</style>
