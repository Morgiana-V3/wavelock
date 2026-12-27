<template>
  <div class="view--phone-network">
    <div
      v-if="only || hidden.size"
      class="chips"
    >
      <button
        class="chip"
        :data-tip="only || [...hidden].join('\n')"
        @click="showAll"
      >
        <span class="chip-text">{{ only ? '只看 ' + only : '已隐藏 ' + hidden.size + ' 个域名' }}</span>
        <X :size="13" />
      </button>
    </div>

    <div
      v-show="!isExpanded"
      ref="list"
      class="list"
      aria-label="手机请求"
    >
      <div
        v-if="!shown.length"
        class="empty"
      >
        <p>{{ empty.text }}</p>
        <button
          v-if="empty.action"
          class="empty-btn"
          :disabled="isBusy"
          @click="empty.run"
        >
          {{ empty.action }}
        </button>
      </div>

      <template
        v-for="item in items"
        :key="item.key"
      >
        <div
          v-if="item.kind === 'action'"
          class="action-row"
        >
          <span class="time">{{ formatTime(item.action.at) }}</span>
          <span class="action-name">{{ item.action.label }}</span>
          <span class="action-count">{{ item.count ? item.count + ' 条请求' : '还没有新请求' }}</span>
        </div>
        <button
          v-else
          class="request-row"
          :class="{ 'is-active': item.row.id === selected, 'is-tunnel': item.row.method === 'CONNECT' }"
          :aria-pressed="item.row.id === selected"
          @click="selected = selected === item.row.id ? '' : item.row.id"
          @contextmenu="rowMenu($event, item.row)"
        >
          <span class="time">{{ formatTime(item.row.startedAt) }}</span>
          <span class="method">{{ item.row.method === 'CONNECT' ? 'HTTPS' : item.row.method }}</span>
          <span
            class="link"
            :data-tip="
              item.row.method === 'CONNECT'
                ? '内容已加密，只能看到域名。右键可把此站点加入「HTTPS 范围」'
                : item.row.url
            "
          >
            <span class="host">{{ hostOf(item.row) }}</span>
            <span
              v-if="item.row.method !== 'CONNECT'"
              class="path"
            >
              {{ pathOf(item.row) }}
            </span>
          </span>
          <span
            v-if="item.row.changes || item.row.rule"
            class="rule-dot"
            data-tip="已命中规则"
          />
          <span
            class="status"
            :class="{ 'is-error': isFailed(item.row), 'is-ok': isOk(item.row) }"
          >
            {{ item.row.status === null ? '…' : item.row.status || '失败' }}
          </span>
          <span class="duration">{{ item.row.status === null ? '' : item.row.durationMs + ' ms' }}</span>
        </button>
      </template>
    </div>

    <RequestDetail
      v-if="current"
      v-model:expanded="isExpanded"
      class="detail"
      :current="current"
      @close="selected = ''"
      @pin="selected = $event"
      @create="(rule) => emit('create', rule)"
      @compose="tools = { tab: 'compose', row: $event }"
      @frames="tools = { tab: 'frames', row: $event }"
      @breakpoint="tools = { tab: 'pause', row: $event }"
    />
    <DebugDialog
      v-if="tools"
      :initial="tools.tab"
      :row="tools.row"
      :ids="shown.map((row) => row.id)"
      @close="tools = undefined"
    />
  </div>
</template>
<script lang="ts" setup>
/** 手机调试页右侧的实时请求。新请求接在底部，点选后在下方查看详情，不离开手机画面。 */
import { computed, nextTick, ref, watch } from 'vue'
import { EyeOff, Globe, ListFilter, Plus, RotateCw, ShieldCheck, Waypoints, X } from 'lucide-vue-next'
import type { Rule } from '@/module/rule'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'
import { copyItem, openMenu } from '@/renderer/tool/menu'
import { groupRows, pickPhoneRows, type PhoneAction } from '@/renderer/tool/phone-traffic'
import { createDraft, isFailed } from '@/renderer/tool/traffic'
import type { Traffic } from '@/type/traffic'
import DebugDialog from './DebugDialog.vue'
import RequestDetail from './RequestDetail.vue'

type NetKind = 'all' | 'api' | 'error'
const props = defineProps<{
  active: boolean
  actions: PhoneAction[]
  kind: NetKind
  term: string
  isConnected: boolean
}>()
const emit = defineEmits<{ create: [rule: Rule]; open: [id: string]; connect: [] }>()
const { state, requests, run, isBusy } = workbench
const { openSites } = useHttps()

const list = ref<HTMLElement>()
const selected = ref('')
const isExpanded = ref(false)
const since = ref(0)
const only = ref('')
const hidden = ref(new Set<string>())
const tools = ref<{ tab: 'compose' | 'frames' | 'pause'; row: Traffic }>()

const nameOf = (row: Traffic) => URL.parse(row.url)?.hostname ?? ''
const rows = computed(() => pickPhoneRows(requests.value).filter((row) => row.startedAt >= since.value))
const shown = computed(() => {
  const term = props.term.trim().toLowerCase()
  return rows.value.filter((row) => {
    if (props.kind === 'api' && row.resource !== 'api' && row.resource !== 'ws') return false
    if (props.kind === 'error' && !isFailed(row)) return false
    if (only.value ? nameOf(row) !== only.value : hidden.value.has(nameOf(row))) return false
    return (
      !term || [row.method, row.url, String(row.status ?? '')].some((v) => v.toLowerCase().includes(term))
    )
  })
})
const items = computed(() =>
  shown.value.length
    ? groupRows(
        shown.value,
        props.actions.filter((action) => action.at >= since.value)
      )
    : []
)
const current = computed(() => shown.value.find((row) => row.id === selected.value))
const errors = computed(() => rows.value.filter(isFailed).length)
watch(current, (row) => {
  if (!row) isExpanded.value = false
})

const empty = computed((): { text: string; action?: string; run?: () => void } => {
  if (rows.value.length) return { text: '没有符合条件的请求', action: '显示全部域名', run: showAll }
  if (state.value?.isPaused)
    return { text: '已暂停记录请求。', action: '继续记录', run: () => void run({ kind: 'pause' }) }
  if (!props.isConnected)
    return {
      text: '开启 USB 代理后，手机发出的请求会实时显示在这里。',
      action: '开启 USB 代理',
      run: () => emit('connect')
    }
  const proxy = state.value?.proxy
  if (proxy && !proxy.isRecordingAll)
    return {
      text: '现在只记录相关请求。',
      action: '记录全部请求',
      run: () => void run({ kind: 'configure', port: proxy.port, isRecordingAll: true })
    }
  return { text: '在左侧操作手机，发出的请求会实时显示在这里。' }
})

const showAll = () => {
  only.value = ''
  hidden.value = new Set()
}
const isOk = (row: Traffic) => Boolean(row.status && row.status >= 200 && row.status < 300)
const hostOf = (row: Traffic) => URL.parse(row.url)?.host ?? row.url
const pathOf = (row: Traffic) => {
  const url = URL.parse(row.url)
  return url ? url.pathname + url.search : ''
}
const formatTime = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false })

const rowMenu = (event: MouseEvent, row: Traffic) => {
  const host = nameOf(row)
  const isTunnel = row.method === 'CONNECT'
  openMenu(
    event,
    '请求操作',
    [
      copyItem('复制网址', row.url),
      !isTunnel && {
        label: '编辑并重放',
        icon: RotateCw,
        run: () => {
          tools.value = { tab: 'compose', row }
        }
      },
      { label: '在「网络请求」中查看', icon: Waypoints, run: () => emit('open', row.id) }
    ],
    [
      {
        label: '只看此域名',
        icon: Globe,
        disabled: !host,
        run: () => {
          only.value = host
        }
      },
      {
        label: '隐藏此域名',
        icon: EyeOff,
        disabled: !host,
        run: () => {
          hidden.value = new Set([...hidden.value, host])
          only.value = ''
        }
      },
      (!!only.value || hidden.value.size > 0) && { label: '显示全部域名', icon: ListFilter, run: showAll }
    ],
    [
      isTunnel && { label: '把此站点加入 HTTPS 范围', icon: ShieldCheck, run: () => openSites(row.url) },
      {
        label: '从请求创建规则',
        icon: Plus,
        disabled: isBusy.value,
        run: () => emit('create', createDraft(row, isTunnel ? 'host' : 'forward'))
      }
    ]
  )
}

/** 停在底部时跟随新请求，往上翻看时保持位置。 */
let isFollowing = true
const follow = async () => {
  await nextTick()
  if (list.value && isFollowing) list.value.scrollTop = list.value.scrollHeight
}
watch(
  () => items.value.at(-1)?.key,
  () => {
    const el = list.value
    if (el?.clientHeight) isFollowing = el.scrollHeight - el.scrollTop - el.clientHeight < 40
    void follow()
  }
)
watch(
  () => props.active,
  (active) => active && void follow()
)
watch(selected, async (id, previous) => {
  if (!id || previous) return
  await nextTick()
  list.value?.querySelector('.request-row.is-active')?.scrollIntoView({ block: 'nearest' })
})

/** 只清空这里的显示，「网络请求」中的记录仍然保留。 */
const clear = () => {
  since.value = Date.now()
  selected.value = ''
}
defineExpose({ clear, errors, total: computed(() => rows.value.length) })
</script>
<style lang="less" scoped>
.view--phone-network {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;

  .chips {
    flex-shrink: 0;
    padding: 8px 12px 0;
  }

  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    padding: 2px 8px 2px 10px;
    border: 1px solid var(--accent-border);
    border-radius: 99px;
    background: var(--accent-soft);
    font: 500 12px/18px var(--body);
    color: var(--accent-ink);
  }

  .chip-text {
    .ellipsis();
  }

  .list {
    flex: 1 1 0;
    min-height: 0;
    padding-bottom: 8px;
    overflow: auto;
    font-variant-numeric: tabular-nums;
  }

  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    padding: 48px 24px;
    font: 13px/1.6 var(--body);
    color: var(--muted);
    text-align: center;
  }

  .empty-btn {
    .secondary();
  }

  .action-row,
  .request-row {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 4px 16px;
    font: 12px/20px var(--mono);
    text-align: left;
  }

  // 用户的操作作为分组标题，下面是它引出的请求。
  .action-row {
    margin-top: 8px;
    border-top: var(--hairline);
    padding-top: 8px;
    font-family: var(--body);

    &:first-child {
      margin-top: 0;
      border-top: 0;
    }
  }

  .action-name {
    font-weight: 600;
    color: var(--ink);
  }

  .action-count {
    color: var(--muted);
  }

  .request-row {
    color: var(--text);

    &:hover {
      background: var(--rail);
    }

    &.is-active {
      background: var(--accent-soft);
    }

    &:focus-visible {
      outline-offset: -2px;
    }

    &.is-tunnel .host {
      color: var(--muted);
    }
  }

  .time {
    flex-shrink: 0;
    font: 12px/20px var(--mono);
    color: var(--subtle);
  }

  .method {
    flex-shrink: 0;
    width: 46px;
    overflow: hidden;
    font-weight: 600;
    color: var(--muted);
  }

  .link {
    display: flex;
    flex: 1;
    min-width: 0;
    gap: 1px;
  }

  .host {
    flex: 0 1 auto;
    max-width: 60%;
    .ellipsis();
    color: var(--muted);
  }

  .path {
    flex: 1 1 0;
    .ellipsis();
    color: var(--ink);
  }

  .rule-dot {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
  }

  .status {
    flex-shrink: 0;
    width: 28px;
    font-weight: 600;
    color: var(--muted);

    &.is-ok {
      color: var(--recording);
    }
    &.is-error {
      color: var(--danger);
    }
  }

  .duration {
    flex-shrink: 0;
    width: 62px;
    font-family: var(--body);
    color: var(--muted);
    text-align: right;
  }

  .detail {
    flex: 1.2 1 0;
    min-height: 0;
    border-top: var(--hairline);
  }

  @container (max-width: 520px) {
    .duration {
      display: none;
    }
  }

  @container (max-width: 400px) {
    .request-row .time {
      display: none;
    }
  }
}
</style>
