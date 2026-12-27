<template>
  <aside
    class="view--request-detail"
    aria-label="请求详情"
  >
    <div class="heading">
      <div class="title-wrap">
        <span
          v-if="current"
          class="status"
          :class="{
            'is-ok': current.status && current.status >= 200 && current.status < 300,
            'is-redirect': current.status && current.status >= 300 && current.status < 400,
            'is-warn': current.status && current.status >= 400 && current.status < 500,
            'is-error': current.status !== null && (current.status === 0 || current.status >= 500)
          }"
        >
          {{ current.status === null ? '等待中' : current.status || '失败' }}
        </span>
        <span
          v-if="current && current.status !== null"
          class="metrics"
        >
          {{ formatSize(current.sizeBytes) }} · {{ current.durationMs }} ms
        </span>
      </div>

      <div class="head-actions">
        <button
          v-if="current && current.method !== 'CONNECT'"
          class="icon-action"
          aria-label="编辑并重放"
          data-tip="编辑并重放此请求"
          @click="emit('compose', current)"
        >
          <RotateCw :size="14" />
        </button>
        <button
          v-if="current && current.method !== 'CONNECT'"
          class="icon-action"
          aria-label="设置断点"
          data-tip="为此地址设置断点"
          @click="emit('breakpoint', current)"
        >
          <PauseCircle :size="14" />
        </button>
        <button
          v-if="curlCommand"
          class="icon-action"
          aria-label="复制 cURL"
          data-tip="复制 PowerShell cURL 命令"
          @click="copy(curlCommand, '已复制 cURL 命令')"
        >
          <Terminal :size="14" />
        </button>
        <button
          class="rule-btn"
          :disabled="!current"
          @click="createRule"
        >
          <SlidersHorizontal :size="13" />
          {{ matchingRule ? '编辑规则' : '创建规则' }}
        </button>
        <button
          v-if="!expanded && dock"
          class="icon-action"
          :aria-label="dock === 'bottom' ? '详情停靠右侧' : '详情停靠底部'"
          :data-tip="dock === 'bottom' ? '切换到右侧分栏' : '切换到底部分栏'"
          @click="emit('toggleDock')"
        >
          <PanelRight
            v-if="dock === 'bottom'"
            :size="15"
          />
          <PanelBottom
            v-else
            :size="15"
          />
        </button>
        <button
          class="icon-action"
          :aria-label="expanded ? '收起详情' : '展开详情'"
          :data-tip="expanded ? '退出全屏详情 (Esc)' : '全屏展开详情'"
          @click="expanded = !expanded"
        >
          <component
            :is="expanded ? Minimize2 : Maximize2"
            :size="14"
          />
        </button>
        <button
          class="icon-action"
          aria-label="关闭详情"
          data-tip="关闭详情"
          @click="emit('close')"
        >
          <X :size="15" />
        </button>
      </div>
    </div>

    <template v-if="current">
      <div
        class="address"
        @contextmenu="addressMenu($event, current)"
      >
        <span class="method">{{ current.method }}</span>
        <span
          class="path"
          :data-tip="current.url"
        >
          {{ current.url }}
        </span>
        <button
          class="copy-btn"
          data-tip="复制网址"
          aria-label="复制网址"
          @click="copy(current.url)"
        >
          <Copy :size="14" />
        </button>
      </div>

      <nav
        class="detail-nav"
        aria-label="详情分类"
      >
        <button
          v-for="item in tabs"
          :key="item.key"
          class="tab-btn"
          :class="{ 'is-active': tab === item.key }"
          :aria-pressed="tab === item.key"
          @click="selectTab(item.key)"
        >
          {{ item.title }}
        </button>
        <button
          v-if="current.status === 101"
          class="tab-btn is-ws"
          @click="emit('frames', current)"
        >
          消息帧
        </button>
      </nav>

      <div
        :key="current.id + tab"
        class="content"
      >
        <p
          v-if="issue"
          class="tip"
        >
          {{ issue }}
        </p>
        <p
          v-if="current.error"
          class="tip is-error"
        >
          {{ current.error }}
        </p>
        <div
          v-if="current.method === 'CONNECT'"
          class="tunnel"
        >
          <button
            class="inspect-btn"
            @click="openSites(current.url)"
          >
            加入 HTTPS 范围
          </button>
          <Tooltip
            label="HTTPS 隧道说明"
            text="内容已加密，只能看到域名。把站点加入「HTTPS 范围」后，新请求就能查看正文。"
          />
        </div>
        <FieldList
          v-if="tab === 'overview'"
          :items="facts"
        />
        <details
          v-if="tab !== 'response' && query.length"
          open
          class="group"
        >
          <summary
            class="subtitle"
            @contextmenu="groupMenu($event, query, '查询参数', true)"
          >
            <ChevronRight :size="14" />
            查询参数
            <span class="count">{{ query.length }}</span>
          </summary>
          <FieldList
            :items="query"
            parse
          />
        </details>
        <template v-if="tab !== 'overview' && detail">
          <BodyViewer
            :title="tab === 'request' ? '请求体' : '响应体'"
            :body="body ?? ''"
            :preview="tab === 'request' ? detail.requestPreview : detail.responsePreview"
            :mime="headers?.['content-type'] ?? ''"
            :hint="bodyHint"
            :url="current.url"
            :edit-label="canUseResponse ? (isProxyHttps ? '修改响应' : '用响应创建模拟规则') : undefined"
            @edit="editResponse"
          >
            <button
              v-if="canUseResponse"
              class="sample-btn"
              @click="editResponse"
            >
              {{ isProxyHttps ? '修改响应' : '用响应创建模拟规则' }}
            </button>
            <template #note>
              <p
                v-if="tab === 'response' && isProxyHttps && responseHint"
                class="change-tip"
              >
                {{ responseHint }}
                <button
                  v-if="activeEdit"
                  class="inspect-btn"
                  @click="workbench.run({ kind: 'removeFields', key: activeEdit.key })"
                >
                  恢复原响应
                </button>
              </p>
            </template>
          </BodyViewer>
          <details
            open
            class="group"
          >
            <summary
              class="subtitle"
              @contextmenu="groupMenu($event, fields, tab === 'request' ? '请求头' : '响应头')"
            >
              <ChevronRight :size="14" />
              {{ tab === 'request' ? '请求头' : '响应头' }}
              <span class="count">{{ fields.length }}</span>
            </summary>
            <FieldList
              v-if="fields.length"
              :items="fields"
            />
            <p
              v-else
              class="tip"
            >
              {{ tab === 'response' && current.status === null ? '等待响应…' : '无可显示的标头' }}
            </p>
          </details>
          <details
            v-if="tab === 'response' && trailers.length"
            open
            class="group"
          >
            <summary
              class="subtitle"
              @contextmenu="groupMenu($event, trailers, '响应尾部字段')"
            >
              <ChevronRight :size="14" />
              响应尾部字段
              <span class="count">{{ trailers.length }}</span>
            </summary>
            <FieldList
              v-if="trailers.length"
              :items="trailers"
            />
          </details>
        </template>
        <p
          v-else-if="tab !== 'overview' && !issue"
          class="tip"
        >
          读取中…
        </p>
      </div>
    </template>
    <ResponseEditor
      v-if="editing"
      :id="editing.request.id"
      :route="getKey(editing.request)"
      :fields="editing.fields"
      @close="editing = undefined"
      @fixed="useFixed"
    />
  </aside>
</template>
<script lang="ts" setup>
/** 请求详情检视器：内置重放、断点、cURL、创建规则、右侧/底部停靠切换和全屏展开。 */
import { computed, shallowRef } from 'vue'
import {
  ChevronRight,
  Copy,
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelRight,
  PauseCircle,
  RotateCw,
  SlidersHorizontal,
  Terminal,
  X
} from 'lucide-vue-next'
import { limit } from '@/config/limit'
import { isJson, collectFields, getKey, type FieldEdit } from '@/module/response'
import { jsonSchema, type Rule } from '@/module/rule'
import { addressMenu } from '@/renderer/tool/request-menu'
import { openMenu, copyItem } from '@/renderer/tool/menu'
import { curlFor, fieldText } from '@/renderer/tool/request-table'
import { copy } from '@/renderer/tool/copy'
import ResponseEditor from './ResponseEditor.vue'
import BodyViewer from './BodyViewer.vue'
import FieldList from '@/renderer/component/FieldList.vue'
import { useDetail } from '@/renderer/hook/use-detail'
import Tooltip from '@/renderer/component/Tooltip.vue'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'
import { createDraft, formatSize, labels, isHttpsRequest } from '@/renderer/tool/traffic'
import type { Traffic } from '@/type/traffic'

const props = defineProps<{
  current?: Traffic
  /** 不传时停靠位置固定，不显示切换按钮 */
  dock?: 'right' | 'bottom'
}>()
const expanded = defineModel<boolean>('expanded', { default: false })
const emit = defineEmits<{
  create: [rule: Rule]
  pin: [id: string]
  frames: [row: Traffic]
  compose: [row: Traffic]
  breakpoint: [row: Traffic]
  toggleDock: []
  close: []
}>()
const tabs = [
  { key: 'overview', title: '概览' },
  { key: 'request', title: '请求' },
  { key: 'response', title: '响应' }
] as const
const tab = defineModel<(typeof tabs)[number]['key']>('tab', { default: 'overview' })
const selectTab = (name: typeof tab.value) => {
  tab.value = name
  if (props.current) emit('pin', props.current.id)
}
const { detail, issue } = useDetail(
  computed(() => (workbench.tab.value === (props.dock ? 'network' : 'mobile') ? props.current : undefined)),
  computed(() => (tab.value === 'overview' ? 'none' : tab.value))
)
const curlCommand = computed(() => (props.current ? curlFor(props.current) : undefined))
const query = computed(() => Array.from(URL.parse(props.current?.url ?? '')?.searchParams.entries() ?? []))
const isProxyHttps = computed(() => isHttpsRequest(props.current))
const facts = computed<[string, string][]>(() => {
  const request = props.current
  if (!request) return []
  return [
    { label: '状态', value: request.status ?? '等待响应' },
    {
      label: '来源',
      value:
        request.source === 'proxy'
          ? isProxyHttps.value
            ? '本机代理 · 已解密 HTTPS'
            : request.isPhone
              ? 'USB 手机 · 本机代理'
              : '本机代理'
          : request.source === 'phone'
            ? 'Wi-Fi 手机'
            : request.source === 'managed'
              ? '调试浏览器'
              : 'USB 手机网页'
    },
    { label: '资源类型', value: labels[request.resource] },
    { label: '请求时间', value: new Date(request.startedAt).toLocaleTimeString('zh-CN', { hour12: false }) },
    { label: '耗时', value: request.durationMs + ' ms' },
    { label: '响应大小', value: formatSize(request.sizeBytes) },
    ...(detail.value?.responseHeaders['x-whistle-response-for']
      ? [{ label: '响应标注 IP', value: detail.value.responseHeaders['x-whistle-response-for'] }]
      : []),
    {
      label: '处理方式',
      value: detail.value?.destination ?? (request.method === 'CONNECT' ? 'HTTPS 隧道' : '原站响应')
    }
  ].map(({ label, value }) => [label, String(value)])
})
const body = computed(() =>
  tab.value === 'request' ? detail.value?.requestBody : detail.value?.responseBody
)
const headers = computed(() =>
  tab.value === 'request' ? detail.value?.requestHeaders : detail.value?.responseHeaders
)
const fields = computed(() => Object.entries(headers.value ?? {}))
const trailers = computed(() => Object.entries(detail.value?.responseTrailers ?? {}))
const bodyHint = computed(() => {
  const row = props.current
  if (row?.method === 'CONNECT') return 'HTTPS 隧道没有可读正文'
  if (tab.value === 'request') return '无请求体'
  if (row?.status === null) return '等待响应…'
  if (row?.status === 304) return '304 · 复用浏览器缓存'
  if (row?.method === 'HEAD' || row?.status === 204 || row?.status === 205) return '此请求没有响应体'
  if (row?.sizeBytes && row.resource === 'image') return '此记录未保存图片，请刷新网页'
  return '无响应体'
})
const matchingRule = computed(() => {
  const row = props.current
  if (!row) return
  return workbench.rules.value.find((rule) => rule.id === row.ruleId)
})
const createRule = () =>
  emit(
    'create',
    matchingRule.value ?? createDraft(props.current, props.current?.method === 'CONNECT' ? 'host' : 'forward')
  )
const canUseResponse = computed(() => {
  if (
    tab.value !== 'response' ||
    !props.current ||
    !body.value ||
    body.value.length > limit.editBytes ||
    detail.value?.responsePreview ||
    (isProxyHttps.value && !getKey(props.current)) ||
    (!isProxyHttps.value && matchingRule.value?.action.kind === 'mock')
  )
    return false
  return jsonSchema.safeParse(body.value).success
})

const editing = shallowRef<{ request: Traffic; body: string; fields: FieldEdit[] }>()
const activeEdit = computed(() =>
  workbench.state.value?.responseEdits.find((item) => item.key === getKey(props.current))
)
const responseHint = computed(() => {
  if (detail.value?.changeNote) return detail.value.changeNote
  if (!getKey(props.current) && body.value) return '当前请求方法或地址不支持从响应创建修改。'
  if (props.current?.rule === 'mock') return '这是模拟响应。停用对应规则后恢复真实响应。'
  if (props.current?.changes) return '本次已修改 ' + props.current.changes + ' 个字段，其他值来自原服务。'
  if (activeEdit.value) return '已设置 ' + activeEdit.value.fields.length + ' 项字段修改，下一次请求生效。'
  return ''
})
const createFixed = (request: Traffic, text: string) => {
  const rule = createDraft(request, 'mock')
  const status = request.status ?? 200
  rule.action = { kind: 'mock', status, json: text, delayMs: 0 }
  emit('create', rule)
}
const useFixed = () => {
  if (!editing.value) return
  createFixed(editing.value.request, editing.value.body)
  editing.value = undefined
}
const editResponse = () => {
  const request = props.current
  if (!request || !body.value || !canUseResponse.value) return
  if (matchingRule.value?.action.kind === 'mock') return emit('create', matchingRule.value)
  const url = URL.parse(request.url)
  const mime = detail.value?.responseHeaders['content-type'] ?? ''
  if (
    url &&
    getKey(request) &&
    request.rule !== 'mock' &&
    workbench.isInspecting(url.origin) &&
    isJson(mime)
  ) {
    const fields = collectFields(body.value)
    if (fields.length) {
      editing.value = { request, body: body.value, fields }
      return
    }
  }
  createFixed(request, body.value)
}

const groupMenu = (event: MouseEvent, entries: [string, string][], name: string, params = false) => {
  if (entries.length) openMenu(event, name, [copyItem('复制全部' + name, fieldText(entries, params))])
}
const { openSites } = useHttps()
</script>
<style lang="less" scoped>
.view--request-detail {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--paper);
  container-type: inline-size;

  .heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: var(--tool-bar);
    padding: 0 8px 0 16px;
    flex-shrink: 0;

    .title-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .status {
      font: 600 15px/20px var(--mono);
      color: var(--muted);
      &.is-ok {
        color: var(--recording);
      }
      &.is-redirect {
        color: var(--accent-ink);
      }
      &.is-warn {
        color: var(--warning);
      }
      &.is-error {
        color: var(--danger);
      }
    }

    .metrics {
      color: var(--muted);
      font: 12px/18px var(--mono);
      .ellipsis();
    }

    .head-actions {
      display: flex;
      align-items: center;
      gap: 2px;
      flex-shrink: 0;
    }

    .icon-action {
      .icon-btn();
    }

    .rule-btn {
      .tool();
      flex-shrink: 0;
      color: var(--text);
    }
  }

  .address {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 0 10px 6px 16px;
    font: 12px/1.5 var(--mono);

    .method {
      flex-shrink: 0;
      padding: 4px 0;
      font-weight: 600;
      color: var(--muted);
    }

    .path {
      min-width: 0;
      max-height: 64px;
      padding: 4px 0;
      overflow: auto;
      overflow-wrap: anywhere;
      color: var(--ink);
    }
  }

  .copy-btn {
    .icon-btn();
    width: 26px;
    min-height: 26px;
    margin-left: auto;
  }

  .detail-nav {
    display: flex;
    gap: 18px;
    padding-inline: 16px;
    border-bottom: var(--hairline);

    .tab-btn {
      padding: 7px 2px 8px;
      margin-bottom: -1px;
      border-bottom: 2px solid transparent;
      font: 500 13px/20px var(--body);
      color: var(--muted);
      transition: color var(--speed);

      &:hover {
        color: var(--ink);
      }

      &.is-active {
        border-bottom-color: var(--accent);
        color: var(--ink);
        font-weight: 600;
      }

      &.is-ws {
        color: var(--violet);
      }
    }
  }

  .content {
    flex: 1;
    padding: 14px 16px 24px;
    overflow: auto;
    overflow-wrap: anywhere;

    .group {
      margin: 16px 0 0;
      &:first-child {
        margin-top: 0;
      }
      & + .view--body-viewer {
        margin-top: 16px;
      }
      .subtitle {
        display: flex;
        align-items: center;
        gap: 6px;
        min-height: 28px;
        font: 600 13px/20px var(--body);
        color: var(--ink);
        cursor: pointer;
        user-select: none;
        &:hover {
          color: var(--accent-ink);
        }
      }
      &[open] .subtitle > svg {
        transform: rotate(90deg);
      }
      .count {
        padding: 0 6px;
        border-radius: 99px;
        background: var(--soft);
        color: var(--muted);
        font: 11px/17px var(--mono);
      }
    }

    .sample-btn {
      .action();
      min-height: 25px;
      padding: 2px 9px;
      border: 1px solid var(--accent-border);
      border-radius: 6px;
      background: var(--accent-soft);
      font-size: 12px;
      font-weight: 500;
      color: var(--accent-ink);
    }

    .tip {
      padding-top: 10px;
      font-size: 12px;
      color: var(--muted);
    }

    .change-tip {
      margin-bottom: 10px;
      padding: 8px 10px;
      border-radius: 6px;
      background: var(--warning-soft);
      border: 1px solid var(--warning-border);
      font: 12px/1.6 var(--body);
      color: var(--text);
    }

    .inspect-btn {
      display: block;
      margin-top: 6px;
      font: 500 13px/20px var(--body);
      color: var(--accent-ink);
      text-decoration: underline;
      text-underline-offset: 3px;
    }

    .tunnel {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 10px;
      padding: 8px 12px;
      border-radius: 6px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);

      .inspect-btn {
        margin-top: 0;
      }
    }

    .tip.is-error {
      padding: 8px 12px;
      border-radius: 6px;
      background: var(--alert);
      border: 1px solid var(--alert-border);
      color: var(--danger);
    }
  }

  @container (max-width: 400px) {
    .heading,
    .detail-nav,
    .content {
      padding-inline: 12px;
    }

    .address {
      padding-inline: 12px;
    }

    .heading .metrics {
      display: none;
    }
  }
}
</style>
