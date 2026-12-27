<template>
  <section
    v-if="state"
    ref="page"
    class="view--rule-list"
    @contextmenu.self="listMenu"
  >
    <header
      class="top"
      @contextmenu.self="listMenu"
    >
      <div class="filters">
        <div
          class="modes"
          role="group"
          aria-label="规则视图"
        >
          <button
            v-for="item in modes"
            :key="item.key"
            class="mode-btn"
            :aria-label="item.label"
            :aria-pressed="mode === item.key"
            :data-tip="item.label"
            @click="mode = item.key"
          >
            <component
              :is="item.icon"
              :size="15"
            />
            <span class="mode-text">{{ item.short }}</span>
          </button>
        </div>

        <label class="search">
          <Search :size="15" />
          <input
            id="rule-search"
            v-model="query"
            type="search"
            placeholder="搜索规则、域名或指令…"
            aria-label="搜索规则"
            autocomplete="off"
          />
          <kbd
            v-if="!query"
            class="shortcut"
          >
            Ctrl F
          </kbd>
        </label>

        <button
          v-if="missing.length"
          class="scope-btn"
          aria-label="配置 HTTPS 规则"
          :data-tip="missing.length + '  条规则要解密 HTTPS 才能完整生效，点击选择站点'"
          @click="openSites()"
        >
          <ShieldAlert :size="14" />
          <span class="label">
            {{ state.https.isEnabled ? '调整 HTTPS 范围' : '设置 HTTPS' }}
          </span>
        </button>
      </div>

      <div class="toolbar">
        <button
          class="tool-btn"
          aria-label="规则资源"
          data-tip="规则里引用的文本、脚本、模板和本地目录"
          @click="resources = true"
        >
          <Database :size="15" />
          <span class="tool-text">资源</span>
        </button>
        <Tooltip text="检查网址匹配">
          <button
            class="tool-btn"
            aria-label="检查网址"
            @click="check()"
          >
            <ScanSearch :size="15" />
            <span class="tool-text">检查</span>
          </button>
        </Tooltip>
        <Tooltip text="批量导入规则">
          <button
            class="tool-btn"
            aria-label="批量导入"
            @click="isImporting = true"
          >
            <Import :size="15" />
          </button>
        </Tooltip>
        <Tooltip
          v-if="text.trim()"
          text="导出规则原文"
        >
          <button
            class="tool-btn"
            aria-label="导出"
            @click="exportKind = 'rules'"
          >
            <Download :size="15" />
          </button>
        </Tooltip>
        <button
          class="tool-btn"
          aria-label="规则文本用法"
          aria-haspopup="dialog"
          data-tip="规则写法、示例和快捷键"
          @click="isHelpOpen = true"
        >
          <CircleHelp :size="15" />
        </button>
        <button
          class="add-btn"
          :class="{ 'is-secondary': enabled && !state.proxy.isRunning }"
          @click="emit('edit', createDraft())"
        >
          <Plus :size="15" />
          新建规则
        </button>
      </div>
    </header>

    <div
      v-if="problem || isClearing"
      class="feedback"
      role="alert"
    >
      <CircleAlert :size="15" />
      <button
        v-if="issue"
        class="line-btn"
        @click="locate(issue.line)"
      >
        第 {{ issue.line }} 行
      </button>
      <span
        class="message"
        :data-tip="problem"
      >
        {{ isClearing ? '清空当前环境的全部规则？' : problem }}
      </span>
      <span
        v-if="!isClearing"
        class="status"
      >
        未应用
      </span>
      <button
        v-if="isClearing"
        class="restore-btn is-danger"
        @click="save(true)"
      >
        确认清空
      </button>
      <button
        v-if="failure"
        class="restore-btn"
        @click="save()"
      >
        重试
      </button>
      <button
        class="restore-btn"
        @click="restore"
      >
        还原
      </button>
    </div>

    <div
      ref="workspace"
      class="split-area"
      :class="{ 'is-split': mode === 'split', 'is-dragging': isResizing }"
      :style="mode === 'split' ? { '--editor-ratio': editorRatio + '%' } : undefined"
    >
      <section
        v-show="mode !== 'list'"
        class="pane editor-pane"
      >
        <div class="pane-head">
          <span class="pane-title">规则原文</span>

          <div class="pane-actions">
            <span
              v-if="isDirty || (isSaving && !isSwitching)"
              class="sync-badge"
              :class="{ 'is-dirty': isDirty, 'is-saving': isSaving }"
              aria-live="polite"
            >
              <span class="sync-dot" />
              {{ isSaving ? '保存中…' : '未保存' }}
            </span>

            <button
              v-if="isDirty && !isClearing"
              class="mini-btn is-accent"
              data-tip="保存并生效 (Ctrl+S)"
              @click="save(false, true)"
            >
              <Save :size="13" />
              保存
              <kbd class="btn-kbd">Ctrl+S</kbd>
            </button>
            <button
              v-if="isDirty && !problem && !isClearing"
              class="mini-btn"
              data-tip="放弃未保存的修改"
              @click="restore"
            >
              还原
            </button>
            <button
              v-if="!text.trim()"
              class="mini-btn"
              data-tip="填入一条常用规则作为示例"
              @click="insertSample"
            >
              <Sparkles :size="13" />
              填入示例
            </button>
          </div>
        </div>

        <RuleEditor
          :key="state.activeId"
          ref="editor"
          :text="text"
          :entries="entries"
          :previews="isDirty ? undefined : previews"
          :issues="isDirty ? undefined : state.ruleIssues"
          :error-line="issue?.line"
          @change="change"
          @save="save(false, true)"
          @check="check"
          @help="isHelpOpen = true"
          @focus-line="selectedLine = $event"
          @composing="isComposing = $event"
        />
      </section>

      <div
        v-if="mode === 'split'"
        class="splitter"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整编辑器与规则列表宽度"
        data-tip="拖动调整宽度，双击重置"
        @pointerdown="startResize"
        @dblclick="resetRatio"
      />

      <section
        v-if="mode !== 'text'"
        class="pane list-pane"
        @contextmenu.self="listMenu"
      >
        <div
          v-if="!rules.length"
          class="empty-guide"
          @contextmenu="listMenu"
        >
          <Empty
            label="暂无代理规则"
            is-small
          />
          <p class="empty-title">暂无代理规则</p>
          <p class="empty-desc">
            写一行规则，就能把开发域名指向本机服务，例如
            <code>app.dev.test 127.0.0.1:8080</code>
          </p>
          <div class="empty-actions">
            <button
              class="empty-primary"
              @click="emit('edit', createDraft())"
            >
              <Plus :size="14" />
              新建规则
            </button>
            <button
              class="empty-secondary"
              @click="insertSample"
            >
              <Sparkles :size="14" />
              插入示例
            </button>
            <button
              class="empty-secondary"
              @click="isImporting = true"
            >
              <Import :size="14" />
              批量导入
            </button>
          </div>
        </div>

        <div
          v-else-if="!filtered.length"
          class="empty-guide"
          @contextmenu="listMenu"
        >
          <Empty
            label="没有符合条件的规则"
            is-filtered
            is-small
          />
          <p class="empty-title">没有符合条件的规则</p>
          <button
            class="empty-secondary"
            @click="clearFilter"
          >
            清除筛选
          </button>
        </div>

        <div
          v-else
          class="table"
        >
          <div
            class="row columns"
            @contextmenu="listMenu"
          >
            <span>启用</span>
            <span>匹配条件</span>
            <span></span>
            <span>目标 / 处理方式</span>
            <span class="status">操作</span>
          </div>
          <div class="table-body">
            <article
              v-for="{ rule, line, summary, preview } in filtered"
              :key="rule.id"
              class="row rule-item"
              @contextmenu="ruleMenu($event, rule, line, summary.detail)"
              :data-line="line"
              :class="{ 'is-idle': !isOn(rule, line), 'is-active': selectedLine === line }"
            >
              <button
                class="toggle-btn"
                role="switch"
                :aria-checked="isOn(rule, line)"
                :aria-label="'启用 ' + displaySource(rule)"
                :disabled="isDirty"
                @click="flip(rule, line)"
              ></button>

              <button
                class="condition"
                :data-tip="preview.tip"
                data-rule-preview
                :aria-description="preview.tip"
                :disabled="isBusy || isDirty"
                @click="emit('edit', rule)"
              >
                <span
                  v-if="rule.method !== '*'"
                  class="method"
                >
                  {{ rule.method }}
                </span>
                <span class="value">{{ displaySource(rule) }}</span>
                <CircleAlert
                  v-if="preview.warning && !rule.row?.unsupported?.length"
                  class="rule-warning"
                  :size="14"
                  aria-label="规则提醒"
                />
              </button>

              <ArrowRight
                :size="13"
                class="arrow"
              />

              <div class="result">
                <span
                  class="value"
                  :data-tip="preview.tip"
                  data-rule-preview
                >
                  {{ summary.target }}
                </span>
                <span
                  v-if="targets[rule.id]"
                  class="target-status"
                  :class="'is-' + targets[rule.id].state"
                  role="img"
                  :aria-label="targets[rule.id].tip"
                  :data-tip="targets[rule.id].tip"
                  data-rule-preview
                >
                  <component
                    :is="targetIcons[targets[rule.id].state]"
                    :size="13"
                  />
                </span>
                <div
                  v-if="summary.options.length"
                  data-tips="group-right"
                  class="options"
                >
                  <button
                    v-for="item in summary.options"
                    :key="item.key"
                    type="button"
                    class="option-btn"
                    :class="{ 'is-warning': item.key === 'unsupported' }"
                    @contextmenu="optionMenu($event, rule, line, item)"
                    :aria-label="'编辑' + item.label"
                    :aria-description="item.tip"
                    :data-tip="
                      preview.warning && (item.key === 'unsupported' || item.key === 'filter')
                        ? preview.tip
                        : item.tip
                    "
                    :data-rule-preview="preview.warning ? '' : undefined"
                    :disabled="isBusy || isDirty"
                    @click="emit('edit', rule)"
                  >
                    <component
                      :is="optionIcons[item.key]"
                      :size="14"
                    />
                  </button>
                </div>
              </div>

              <div class="actions">
                <button
                  class="icon-btn"
                  data-tip="定位到文本"
                  :aria-label="'定位第 ' + line + ' 行'"
                  @click="locate(line)"
                >
                  <TextCursorInput :size="14" />
                </button>
                <button
                  class="icon-btn"
                  data-tip="检查这条规则"
                  :aria-label="'检查 ' + displaySource(rule)"
                  @click="check(rule)"
                >
                  <ScanSearch :size="14" />
                </button>
                <button
                  class="icon-btn"
                  data-tip="编辑"
                  aria-label="编辑"
                  :disabled="isBusy || isDirty"
                  @click="emit('edit', rule)"
                >
                  <Pencil :size="14" />
                </button>
                <button
                  class="icon-btn"
                  data-tip="删除"
                  :aria-label="'删除 ' + displaySource(rule)"
                  @click="pending = rule"
                >
                  <Trash2 :size="14" />
                </button>
              </div>
            </article>
          </div>
        </div>
      </section>
    </div>

    <RuleResources
      v-if="resources"
      :text="text"
      @change="(value) => change(value, true)"
      @close="resources = false"
    />
    <RuleHelp
      v-if="isHelpOpen"
      @close="isHelpOpen = false"
    />
    <RuleImport
      v-if="isImporting"
      @close="isImporting = false"
    />
    <RuleCheck
      v-if="isChecking"
      :initial="initial"
      @edit="editChecked"
      @close="isChecking = false"
    />
    <ConfirmDialog
      v-if="pending"
      title="删除这条规则？"
      action="确认删除"
      :is-busy="isBusy"
      @close="pending = null"
      @confirm="deleteRule"
    >
      {{ displaySource(pending) }} · {{ kinds[pending.action.kind] }}
    </ConfirmDialog>
  </section>
</template>
<script lang="ts" setup>
/** 维护当前环境的代理规则：支持可拖拽左右分栏、独立滚动、实时同步状态与快速编辑。 */
import type { Navigation } from '@/module/mcp'
import { computed, nextTick, reactive, ref, shallowRef, watch } from 'vue'
import {
  Activity,
  ArrowRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleX,
  CodeXml,
  Columns2,
  Copy,
  Database,
  Download,
  Import,
  List,
  ListFilter,
  Pencil,
  Plus,
  Save,
  ScanSearch,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  TextCursorInput,
  ToggleLeft,
  ToggleRight,
  Trash2,
  Waypoints
} from 'lucide-vue-next'
import { displayAction, displaySource, kinds, needsWindow, type Rule } from '@/module/rule'
import Empty from '@/renderer/component/Empty.vue'
import ConfirmDialog from '@/renderer/component/ConfirmDialog.vue'
import Tooltip from '@/renderer/component/Tooltip.vue'
import { workbench } from '@/renderer/store/workbench'
import { openMenu, items, copyItem } from '@/renderer/tool/menu'
import { rulePreview, summarizeRule } from '@/renderer/tool/rule'
import { createDraft } from '@/renderer/tool/traffic'
import { getHttpsSite } from '@/module/https'
import { useHttps } from '@/renderer/hook/use-https'
import { useRuleText } from '@/renderer/hook/use-rule-text'
import { useTargetStatus } from '@/renderer/hook/use-target-status'
import RuleEditor from './RuleEditor.vue'
import RuleCheck from './RuleCheck.vue'
import RuleResources from './RuleResources.vue'
import RuleHelp from './RuleHelp.vue'
import RuleImport from './RuleImport.vue'

const RATIO_KEY = 'wavelock.ruleSplitRatio'
const readRatio = () => {
  try {
    const raw = Number(localStorage.getItem(RATIO_KEY))
    if (Number.isFinite(raw) && raw >= 24 && raw <= 76) return raw
  } catch {
    // 忽略存储限制
  }
  return 45
}

const emit = defineEmits<{ edit: [rule: Rule]; requests: [id: string] }>()
const { state, rules, run, isBusy, exportKind, isInspecting } = workbench
const { openSites } = useHttps()
const {
  text,
  entries,
  isDirty: isChanged,
  isSaving,
  isSwitching,
  issue,
  failure,
  isClearing,
  isComposing,
  save,
  change,
  restore
} = useRuleText()
const isDirty = computed(() => isChanged.value && !isSwitching.value)
const problem = computed(() => issue.value?.message || failure.value)
const editor = ref<InstanceType<typeof RuleEditor>>()
const page = ref<HTMLElement>()
const workspace = ref<HTMLElement>()

const modes = [
  { key: 'split', label: '分栏视图', short: '分栏', icon: Columns2 },
  { key: 'text', label: '仅文本', short: '文本', icon: CodeXml },
  { key: 'list', label: '仅列表', short: '列表', icon: List }
] as const
type Mode = (typeof modes)[number]['key']
const mode = ref<Mode>('split')
const editorRatio = ref(readRatio())
const isResizing = ref(false)

const startResize = (event: PointerEvent) => {
  const container = workspace.value
  if (!container) return
  event.preventDefault()
  const rect = container.getBoundingClientRect()
  isResizing.value = true
  const onMove = (move: PointerEvent) => {
    const next = ((move.clientX - rect.left) / rect.width) * 100
    editorRatio.value = Math.min(72, Math.max(26, Math.round(next * 10) / 10))
  }
  const onUp = () => {
    isResizing.value = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    try {
      localStorage.setItem(RATIO_KEY, String(editorRatio.value))
    } catch {
      // 忽略存储限制
    }
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

const resetRatio = () => {
  editorRatio.value = 45
  try {
    localStorage.setItem(RATIO_KEY, '45')
  } catch {
    // 忽略存储限制
  }
}

// 点下开关立即移动，保存完成后以确认过的规则为准。
const flips = reactive(new Map<number, boolean>())
const isOn = (rule: Rule, line: number) => flips.get(line) ?? rule.isEnabled
const flip = (rule: Rule, line: number) => {
  const active = isOn(rule, line)
  editor.value?.toggle(line, active, rule.row?.end)
  if (isSwitching.value) flips.set(line, !active)
}
watch(isSwitching, (value) => {
  if (!value) flips.clear()
})
const targets = useTargetStatus(computed(() => mode.value !== 'text' && !isDirty.value))
const targetIcons = { ready: CircleCheck, failed: CircleX, unknown: CircleDashed }
const selectedLine = ref<number | null>(null)
const resources = ref(false)
const isHelpOpen = ref(false)
const isImporting = ref(false)
const isChecking = ref(false)
const pending = shallowRef<Rule | null>(null)
const initial = shallowRef<Rule>()
const query = ref('')
const enabled = computed(() => rules.value.filter((rule) => rule.isEnabled).length)
const missing = computed(() => {
  if (!state.value?.proxy.isRunning) return []
  return rules.value.filter((rule) => {
    if (!rule.isEnabled || rule.row?.inactive || rule.action.kind === 'skip' || !needsWindow(rule))
      return false
    const site = getHttpsSite(rule.site)
    return Boolean(site && !isInspecting(site))
  })
})
const optionIcons = {
  unsupported: CircleAlert,
  proxy: Waypoints,
  filter: ListFilter,
  extra: SlidersHorizontal
}
const rows = computed(() =>
  entries.value.map((entry) => ({
    ...entry,
    summary: summarizeRule(entry.rule),
    preview: rulePreview(entry.rule)
  }))
)
const previews = computed(() => new Map(rows.value.map(({ line, preview }) => [line, preview])))
const filtered = computed(() => {
  const search = query.value.trim().toLowerCase()
  return rows.value.filter(({ rule, summary }) => {
    return (
      !search ||
      [
        rule.row?.raw ?? '',
        displaySource(rule),
        summary.target,
        displayAction(rule.action),
        kinds[rule.action.kind],
        rule.method
      ].some((entry) => entry.toLowerCase().includes(search))
    )
  })
})

const clearFilter = () => {
  query.value = ''
}

const insertSample = () => {
  const sample = [
    '# 将开发域名指向本机服务，取消行首 # 即可生效',
    'app.dev.test 127.0.0.1:8080',
    '# api.dev.test/user statusCode://200 resType://json resBody://({"ok":true})'
  ].join('\n')
  change(text.value.trim() ? text.value + '\n' + sample : sample, true)
}

watch(query, (value) => {
  if (value && mode.value === 'text') mode.value = 'split'
})
watch(
  () => state.value?.activeId,
  () => {
    query.value = ''
    selectedLine.value = null
  }
)
const locate = async (line: number) => {
  if (mode.value === 'list') mode.value = 'split'
  await nextTick()
  editor.value?.reveal(line)
}
const check = (rule?: Rule) => {
  initial.value = rule
  isChecking.value = true
}
const editChecked = (rule: Rule) => {
  isChecking.value = false
  emit('edit', rule)
}
const deleteRule = async () => {
  if (!pending.value) return
  if (await run({ kind: 'delete', id: pending.value.id })) pending.value = null
}
const hasDraft = computed(() => isDirty.value || (isSaving.value && !isSwitching.value) || isComposing.value)
const listMenu = (event: MouseEvent) => {
  const blocked = isBusy.value || hasDraft.value
  openMenu(
    event,
    '规则列表',
    [
      { label: '新建规则', icon: Plus, disabled: blocked, run: () => emit('edit', createDraft()) },
      {
        label: '批量导入',
        icon: Import,
        disabled: blocked,
        run: () => {
          isImporting.value = true
        }
      },
      {
        label: '导出规则原文',
        icon: Download,
        disabled: blocked || !text.value.trim(),
        run: () => {
          exportKind.value = 'rules'
        }
      }
    ],
    [
      { label: '检查网址', icon: ScanSearch, run: () => check() },
      {
        label: '规则文本用法',
        icon: CircleHelp,
        run: () => {
          isHelpOpen.value = true
        }
      }
    ]
  )
}
const optionMenu = (
  event: MouseEvent,
  rule: Rule,
  line: number,
  option: ReturnType<typeof summarizeRule>['options'][number]
) => {
  const label = option.key === 'unsupported' ? '未支持的指令' : option.label
  openMenu(
    event,
    label,
    [copyItem('复制' + label, option.raw)],
    [
      {
        label: '编辑规则',
        icon: Pencil,
        disabled: isBusy.value || hasDraft.value,
        run: () => emit('edit', rule)
      },
      { label: '定位到文本', icon: TextCursorInput, disabled: hasDraft.value, run: () => locate(line) }
    ]
  )
}
const ruleMenu = (event: MouseEvent, rule: Rule, line: number, target: string) => {
  const blocked = isBusy.value || hasDraft.value
  const source = displaySource(rule)
  const raw = (state.value?.ruleText ?? '')
    .split('\n')
    .slice(line - 1, rule.row?.end ?? line)
    .join('\n')
  const active = isOn(rule, line)
  openMenu(
    event,
    '规则操作',
    [
      { label: '编辑规则', icon: Pencil, disabled: blocked, run: () => emit('edit', rule) },
      {
        label: active ? '停用规则' : '启用规则',
        icon: active ? ToggleLeft : ToggleRight,
        disabled: blocked,
        run: () => {
          if (!hasDraft.value) flip(rule, line)
        }
      },
      { label: '定位到文本', icon: TextCursorInput, disabled: hasDraft.value, run: () => locate(line) }
    ],
    [
      { label: '查看命中请求', icon: Activity, run: () => emit('requests', rule.id) },
      { label: '检查规则匹配', icon: ScanSearch, run: () => check(rule) }
    ],
    [
      copyItem('复制规则原文', raw),
      {
        label: '复制更多',
        icon: Copy,
        children: items(copyItem('复制匹配条件', source), copyItem('复制目标或指令', target))
      }
    ],
    [
      {
        label: '删除规则…',
        icon: Trash2,
        danger: true,
        disabled: blocked,
        run: () => {
          pending.value = rule
        }
      }
    ]
  )
}
const navigate = async (input: Navigation) => {
  const rule = rules.value.find((item) => item.id === input.ruleId)
  if (input.ruleId && !rule) return false
  if (input.panel === 'editRule') {
    if (!rule) return false
    emit('edit', rule)
  } else if (input.panel === 'check') check(rule)
  else if (input.panel === 'import') isImporting.value = true
  else if (input.panel === 'ruleHelp') isHelpOpen.value = true
  else {
    mode.value = input.view ?? mode.value
    query.value = input.search ?? ''
    const line = rule?.row?.start
    selectedLine.value = line ?? null
    if (line) {
      await nextTick()
      if (mode.value === 'list')
        page.value?.querySelector('[data-line="' + line + '"]')?.scrollIntoView({ block: 'nearest' })
      else await locate(line)
    }
  }
  return true
}
defineExpose({ locate, hasDraft, mode, navigate })
</script>
<style lang="less" scoped>
.view--rule-list {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  container-type: inline-size;

  .top,
  .modes,
  .toolbar,
  .filters,
  .search,
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .top {
    flex-shrink: 0;
    justify-content: space-between;
    gap: 10px;
    height: var(--tool-bar);
    padding: 0 12px;
    border-bottom: var(--hairline);
  }

  .filters {
    gap: 8px;
    flex: 1;
    min-width: 0;
  }

  .modes {
    .segments();
  }

  .mode-btn {
    .segment();
  }

  .search {
    flex: 1;
    min-width: 0;
    max-width: 280px;
    height: 30px;
    padding: 0 7px 0 9px;
    .quiet-field();
    color: var(--muted);

    input {
      min-width: 0;
      flex: 1;
      outline: none;
      font: 13px/18px var(--body);
      color: var(--ink);

      &::-webkit-search-cancel-button {
        cursor: pointer;
      }
    }

    .shortcut {
      .shortcut-key();
    }
  }

  .scope-btn {
    .tool();
    flex-shrink: 0;
    color: var(--warning);
  }

  .toolbar {
    gap: 2px;
    flex-shrink: 0;
  }

  .tool-btn {
    .tool();
  }

  .add-btn {
    .primary();
    margin-left: 6px;
    &.is-secondary {
      .secondary();
    }
  }

  .feedback {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    border-bottom: 1px solid var(--alert-border);
    background: var(--alert);
    font-size: 13px;
    color: var(--danger);

    .line-btn {
      flex: none;
      font-weight: 600;
      text-decoration: underline;
      text-underline-offset: 3px;
    }

    .message {
      .ellipsis();
      flex: 1;
    }

    .status {
      font-size: 12px;
      opacity: 0.85;
    }

    .restore-btn {
      .action();
      min-height: 24px;
      padding: 2px 8px;
      border: 1px solid var(--alert-border);
      background: var(--paper);
      font-size: 12px;
      color: var(--ink);

      &.is-danger {
        background: var(--danger);
        border-color: var(--danger);
        color: #ffffff;
      }
    }
  }

  .split-area {
    display: flex;
    flex: 1;
    min-height: 0;
    min-width: 0;

    &.is-dragging {
      user-select: none;
      cursor: col-resize;
    }

    &:not(.is-split) .pane {
      flex: 1;
    }

    &.is-split {
      .editor-pane {
        flex: 0 0 var(--editor-ratio, 45%);
        min-width: 240px;
      }
      .list-pane {
        flex: 1 1 auto;
        min-width: 300px;
      }
    }
  }

  .pane {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--paper);
    overflow: hidden;
  }

  .pane-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
    height: 34px;
    padding: 0 8px 0 16px;
    border-bottom: var(--hairline);
    font-size: 12px;
    color: var(--muted);
    user-select: none;

    .pane-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-weight: 500;
    }

    .pane-meta {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--subtle);
    }

    .pane-actions {
      display: flex;
      align-items: center;
      gap: 5px;
      margin-left: auto;
    }

    .sync-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 7px;
      border-radius: 99px;
      background: var(--recording-soft);
      color: var(--recording);
      font-size: 11px;
      font-weight: 500;

      .sync-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: currentColor;
      }

      &.is-dirty {
        background: var(--warning-soft);
        color: var(--warning);
      }

      &.is-saving {
        background: var(--accent-soft);
        color: var(--accent-ink);
      }
    }

    .mini-btn {
      .action();
      min-height: 24px;
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 12px;
      color: var(--muted);
      border: var(--hairline);
      background: var(--paper);

      &:hover:enabled {
        color: var(--ink);
      }

      &.is-accent {
        border-color: var(--primary);
        background: var(--primary);
        color: var(--primary-ink);
        &:hover:enabled {
          background: var(--primary-hover);
          color: var(--primary-ink);
        }
        .btn-kbd {
          font: 500 10px/1 var(--body);
          opacity: 0.85;
        }
      }
    }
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
      transition: background var(--speed);
    }

    &:hover::after {
      background: linear-gradient(var(--accent), var(--accent)) center / 2px 100% no-repeat;
    }
  }

  .empty-guide {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    flex: 1;
    gap: 8px;
    padding: 28px 20px;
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
      max-width: 340px;
      font: 13px/1.6 var(--body);
      color: var(--muted);

      code {
        padding: 1px 6px;
        border-radius: 4px;
        background: var(--soft);
        font: 12px/1.5 var(--mono);
        color: var(--ink);
      }
    }

    .empty-actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 8px;
      margin-top: 8px;
    }

    .empty-primary {
      .primary();
      min-height: 32px;
    }

    .empty-secondary {
      .secondary();
      min-height: 32px;
    }
  }

  .table {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }

  .table-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 4px 4px 10px;
  }

  .row {
    display: grid;
    align-items: center;
    grid-template-columns: 36px minmax(0, 1fr) 16px minmax(0, 1.08fr) 104px;
    gap: 10px;
    padding: 0 10px;
  }

  .columns {
    flex-shrink: 0;
    height: 34px;
    padding-inline: 14px;
    border-bottom: var(--hairline);
    font: 500 12px/18px var(--body);
    color: var(--muted);
    user-select: none;

    .status {
      text-align: right;
    }
  }

  .rule-item {
    position: relative;
    height: 36px;
    border-radius: 6px;
    transition: background var(--speed);

    & + .rule-item {
      margin-top: 1px;
    }

    &:hover,
    &:focus-within {
      background: var(--rail);
    }

    &.is-active {
      background: var(--accent-soft);
    }

    .toggle-btn {
      position: relative;
      width: 28px;
      height: 16px;
      border-radius: 99px;
      background: var(--outline);
      transition: background var(--speed);

      &::before {
        position: absolute;
        inset: -8px -5px;
        content: '';
      }

      &::after {
        position: absolute;
        top: 2.5px;
        left: 2.5px;
        width: 11px;
        height: 11px;
        border-radius: 50%;
        background: #ffffff;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
        content: '';
        transition: translate var(--speed-slow) var(--ease);
      }

      &[aria-checked='true'] {
        background: var(--primary);
        &::after {
          background: var(--primary-ink);
          translate: 12px;
        }
      }
    }

    .condition,
    .result {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      min-height: 26px;
      text-align: left;
    }

    .method {
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--accent-soft);
      font: 600 11px/16px var(--mono);
      color: var(--accent-ink);
    }

    .value {
      .ellipsis();
      max-width: 100%;
      font: 12px/20px var(--mono);
    }

    .condition .value {
      color: var(--ink);
    }

    .result .value {
      color: var(--muted);
    }

    .condition:hover .value {
      text-decoration: underline;
      text-underline-offset: 3px;
    }

    .rule-warning {
      flex-shrink: 0;
      color: var(--warning);
    }

    .target-status {
      display: inline-flex;
      align-items: center;
      flex: none;
      height: 24px;
      color: var(--subtle);
      svg {
        pointer-events: none;
      }
      &.is-failed {
        color: var(--danger);
      }
    }

    .arrow {
      color: var(--subtle);
    }

    .options {
      display: inline-flex;
      flex-shrink: 0;
      gap: 1px;
    }

    .option-btn {
      .icon-btn();
      width: 22px;
      min-height: 22px;
      border-radius: 4px;
      background: transparent;
      color: var(--subtle);

      &.is-warning {
        color: var(--danger);
      }

      &:hover:enabled {
        background: var(--selected);
        color: var(--ink);
      }
    }

    &.is-idle:not(:hover):not(:focus-within):not(.is-active) {
      opacity: 0.56;
    }

    .actions {
      justify-content: flex-end;
      gap: 2px;
      opacity: 0;
      transition: opacity var(--speed);
    }

    &:hover .actions,
    &:focus-within .actions,
    &.is-active .actions {
      opacity: 1;
    }

    @media (hover: none) {
      .actions {
        opacity: 1;
      }
    }

    .icon-btn {
      .icon-btn();
      width: 24px;
      min-height: 24px;
      border-radius: 6px;
      &:last-child:hover {
        background: var(--alert);
        color: var(--danger);
      }
    }
  }

  @container (max-width: 960px) {
    .tool-text,
    .mode-text {
      display: none;
    }

    .split-area.is-split {
      flex-direction: column;

      .editor-pane {
        flex: 0 0 42%;
        min-width: 0;
        min-height: 150px;
      }

      .list-pane {
        flex: 1 1 auto;
        min-width: 0;
        border-top: var(--hairline);
      }

      .splitter {
        display: none;
      }
    }
  }

  @container (max-width: 700px) {
    .search .shortcut,
    .scope-btn .label {
      display: none;
    }

    .row {
      gap: 6px;
      grid-template-columns: 30px minmax(0, 1fr) 14px minmax(0, 1fr) 98px;
    }
  }
}
</style>
