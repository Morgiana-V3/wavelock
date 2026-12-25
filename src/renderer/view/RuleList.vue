<template>
  <section
    v-if="state"
    ref="page"
    class="view--rule-list"
    @contextmenu.self="listMenu"
  >
    <div
      class="panel"
      @contextmenu.self="listMenu"
      :class="{ 'is-split': mode === 'split' }"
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
                :size="16"
              />
            </button>
          </div>
          <label class="search">
            <Search :size="15" />
            <input
              id="rule-search"
              v-model="query"
              type="search"
              placeholder="搜索规则"
              aria-label="搜索规则"
              autocomplete="off"
            />
          </label>
          <button
            v-if="rules.length"
            class="count"
            aria-label="仅看已启用规则"
            :aria-pressed="onlyEnabled"
            :data-tip="onlyEnabled ? '显示全部规则' : '仅看已启用规则'"
            @click="filterActive"
          >
            <ListFilter :size="14" />
            {{ enabled }} / {{ rules.length }} 已启用
          </button>
          <button
            v-if="missing.length"
            class="scope-btn"
            aria-label="配置 HTTPS 规则"
            :data-tip="missing.length + ' 条规则处理 HTTPS 请求时需要解密，点击设置适用的站点'"
            @click="openSites()"
          >
            <ShieldAlert :size="15" />
            <span class="label">{{ state.https.isEnabled ? '调整 HTTPS 范围' : '配置 HTTPS' }}</span>
          </button>
        </div>
        <div class="toolbar">
          <button
            class="tool-btn"
            aria-label="规则资源"
            data-tip="Values、脚本和本地映射"
            @click="resources = true"
          >
            <Database :size="16" />
          </button>
          <button
            class="tool-btn"
            aria-label="规则文本用法"
            aria-haspopup="dialog"
            data-tip="用空格或 Tab 分隔地址和操作。点击查看规则示例和快捷键。"
            @click="isHelpOpen = true"
          >
            <CircleHelp :size="16" />
          </button>
          <Tooltip
            v-if="text.trim()"
            text="导出规则原文"
          >
            <button
              class="tool-btn"
              aria-label="导出"
              @click="exportKind = 'rules'"
            >
              <Download :size="16" />
            </button>
          </Tooltip>
          <Tooltip text="检查网址">
            <button
              class="tool-btn"
              aria-label="检查网址"
              @click="check()"
            >
              <ScanSearch :size="17" />
            </button>
          </Tooltip>
          <Tooltip text="批量导入">
            <button
              class="tool-btn"
              aria-label="批量导入"
              @click="isImporting = true"
            >
              <Import :size="17" />
            </button>
          </Tooltip>
          <button
            class="add-btn"
            :class="{ 'is-secondary': enabled && !state.proxy.isRunning }"
            @click="emit('edit', createDraft())"
          >
            <Plus :size="16" />
            新建规则
          </button>
        </div>
      </header>
      <RuleEditor
        v-show="mode !== 'list'"
        :key="state.activeId"
        ref="editor"
        :text="text"
        :entries="entries"
        :previews="isDirty ? undefined : previews"
        :issues="isDirty ? undefined : state.ruleIssues"
        :error-line="issue?.line"
        @change="change"
        @save="save()"
        @check="check"
        @help="isHelpOpen = true"
        @focus-line="selectedLine = $event"
        @composing="isComposing = $event"
      />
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
          class="restore-btn"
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
      <template v-if="mode !== 'text'">
        <Empty
          v-if="!rules.length"
          label="暂无代理规则"
          @contextmenu="listMenu"
        />
        <Empty
          v-else-if="!filtered.length"
          label="没有符合条件的规则"
          @contextmenu="listMenu"
          is-filtered
        />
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
            <span>目标 / 操作</span>
            <span
              class="status"
              aria-live="polite"
            >
              <template v-if="!problem && !isClearing && isDirty">
                {{ isSaving ? '保存中' : '编辑中' }}
              </template>
            </span>
          </div>
          <article
            v-for="{ rule, line, summary, preview } in filtered"
            :key="rule.id"
            class="row rule-item"
            @contextmenu="ruleMenu($event, rule, line, summary.detail)"
            :data-line="line"
            :class="{ 'is-idle': !rule.isEnabled, 'is-active': selectedLine === line }"
          >
            <button
              class="toggle-btn"
              role="switch"
              :aria-checked="rule.isEnabled"
              :aria-label="'启用 ' + displaySource(rule)"
              :disabled="isBusy || isDirty"
              @click="editor?.toggle(line, rule.isEnabled, rule.row?.end)"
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
              :size="14"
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
      </template>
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
/** 维护当前环境的代理规则，提供新建、批量导入与网址检查。 */
import type { Navigation } from '@/module/mcp'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import {
  Activity,
  Copy,
  ToggleLeft,
  ToggleRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleX,
  CircleHelp,
  CodeXml,
  List,
  ListFilter,
  Rows2,
  SlidersHorizontal,
  TextCursorInput,
  Waypoints,
  ArrowRight,
  Download,
  Import,
  Pencil,
  Plus,
  ScanSearch,
  Search,
  ShieldAlert,
  Trash2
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
import { Database } from 'lucide-vue-next'
import RuleResources from './RuleResources.vue'
import RuleHelp from './RuleHelp.vue'
import RuleImport from './RuleImport.vue'

const emit = defineEmits<{ edit: [rule: Rule]; requests: [id: string] }>()
const { state, rules, run, isBusy, exportKind, isInspecting } = workbench
const { openSites } = useHttps()
const { text, entries, isDirty, isSaving, issue, failure, isClearing, isComposing, save, change, restore } =
  useRuleText()
const problem = computed(() => issue.value?.message || failure.value)
const editor = ref<InstanceType<typeof RuleEditor>>()
const page = ref<HTMLElement>()
const modes = [
  { key: 'split', label: '上下分栏', icon: Rows2 },
  { key: 'text', label: '仅文本', icon: CodeXml },
  { key: 'list', label: '仅列表', icon: List }
] as const
type Mode = (typeof modes)[number]['key']
const mode = ref<Mode>('split')
const targets = useTargetStatus(computed(() => mode.value !== 'text' && !isDirty.value))
const targetIcons = { ready: CircleCheck, failed: CircleX, unknown: CircleDashed }
const onlyEnabled = ref(false)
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
    if (onlyEnabled.value && !rule.isEnabled) return false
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
const filterActive = () => {
  if (mode.value === 'text') mode.value = 'split'
  onlyEnabled.value = !onlyEnabled.value
}
watch(query, (value) => {
  if (value && mode.value === 'text') mode.value = 'split'
})
watch(
  () => state.value?.activeId,
  () => {
    query.value = ''
    onlyEnabled.value = false
    selectedLine.value = null
    page.value?.scrollTo(0, 0)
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
const hasDraft = computed(() => isDirty.value || isSaving.value || isComposing.value)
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
  const active = rule.isEnabled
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
          if (!isBusy.value && !hasDraft.value) editor.value?.toggle(line, active, rule.row?.end)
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
    onlyEnabled.value = false
    const line = rule?.row?.start
    selectedLine.value = line ?? null
    if (line) {
      await nextTick()
      if (mode.value === 'list')
        page.value?.querySelector('[data-line="' + line + '"]')?.scrollIntoView({ block: 'nearest' })
      else await locate(line)
    } else page.value?.scrollTo(0, 0)
  }
  return true
}
defineExpose({ locate, hasDraft, mode, navigate })
</script>
<style lang="less" scoped>
.view--rule-list {
  flex: 1;
  min-width: 0;
  min-height: 0;
  padding: 16px clamp(16px, 2vw, 36px) 12px;
  overflow: auto;
  scroll-padding-top: 32px;
  container-type: inline-size;
  .panel {
    display: flex;
    flex-direction: column;
    max-width: 1420px;
    min-height: 100%;
    margin: 0 auto;
  }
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
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
  }
  .tool-btn {
    .icon-btn();
    width: 34px;
    min-height: 34px;
  }
  .add-btn {
    .primary();
    &.is-secondary {
      .secondary();
    }
    min-height: 34px;
  }
  .filters {
    gap: 14px;
    flex: 1;
    min-width: 0;
  }
  .search {
    flex: 1;
    min-width: 0;
    max-width: 264px;
    padding: 7px 10px;
    border: var(--hairline);
    border-radius: 9px;
    background: var(--rail);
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
  }
  .modes {
    flex-shrink: 0;
    gap: 2px;
    padding: 3px;
    border-radius: 9px;
    background: var(--soft);
  }
  .mode-btn {
    .icon-btn();
    width: 31px;
    min-height: 28px;
    border-radius: 7px;
    &[aria-pressed='true'] {
      background: var(--paper);
      box-shadow: var(--segment-shadow);
      color: var(--ink);
    }
  }
  .count {
    .action();
    flex-shrink: 0;
    padding-inline: 7px;
    font: 12px/18px var(--body);
    font-variant-numeric: tabular-nums;
    color: var(--muted);
    &[aria-pressed='true'] {
      background: var(--selected);
      color: var(--ink);
    }
  }
  .scope-btn {
    .action();
    flex-shrink: 0;
    gap: 5px;
    padding-inline: 8px;
    background: var(--soft);
    color: var(--text);
  }
  .view--rule-editor {
    flex: none;
  }
  .feedback {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 6px 0;
    font-size: 12px;
    color: var(--danger);
    .line-btn {
      flex: none;
      text-decoration: underline;
      text-underline-offset: 3px;
    }
    .message {
      .ellipsis();
      flex: 1;
    }
    .restore-btn {
      .action();
      min-height: 26px;
      padding: 2px 7px;
      font-size: 12px;
    }
  }
  .status {
    white-space: nowrap;
    text-align: right;
    color: var(--muted);
  }
  .table {
    flex: none;
  }
  .panel.is-split .table {
    margin-top: 14px;
  }
  .row {
    display: grid;
    align-items: center;
    grid-template-columns: 38px minmax(0, 1fr) 18px minmax(0, 1.1fr) 108px;
    gap: 12px;
    padding: 0 12px;
  }
  .columns {
    position: sticky;
    z-index: 1;
    top: 0;
    height: 32px;
    border-bottom: var(--hairline);
    background: var(--paper);
    font: 12px/18px var(--body);
    color: var(--muted);
    user-select: none;
  }
  .rule-item {
    position: relative;
    height: 35px;
    border-radius: 7px;
    &:hover,
    &:focus-within,
    &.is-active {
      background: var(--soft);
    }
    .toggle-btn {
      position: relative;
      width: 26px;
      height: 15px;
      border-radius: 12px;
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
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: var(--paper);
        content: '';
        transition: translate var(--speed);
      }
      &[aria-checked='true'] {
        background: var(--ink);
        &::after {
          translate: 11px;
        }
      }
    }
    .condition,
    .result {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      min-height: 26px;
      text-align: left;
    }
    .method {
      font: 11px/18px var(--mono);
      color: var(--muted);
    }
    .value {
      .ellipsis();
      max-width: 100%;
      font: 13px/20px var(--mono);
    }
    .condition:hover .value {
      text-decoration: underline;
      text-underline-offset: 3px;
    }
    .rule-warning {
      flex-shrink: 0;
      color: var(--danger);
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
      &.is-ready {
        color: var(--recording);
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
      &.is-warning {
        color: var(--danger);
      }
      width: 22px;
      min-height: 22px;
      border-radius: 5px;
      color: var(--subtle);
      &:hover:enabled {
        background: var(--selected);
        color: var(--ink);
      }
    }
    &.is-idle:not(:hover):not(:focus-within):not(.is-active) {
      color: var(--muted);
      .arrow {
        color: #b7b7b7;
      }
    }
    .actions {
      justify-content: flex-end;
      gap: 1px;
      opacity: 0;
      transition: opacity var(--speed);
    }
    &:hover .actions,
    &:focus-within .actions {
      opacity: 1;
    }
    @media (hover: none) {
      .actions {
        opacity: 1;
      }
    }
    .icon-btn {
      .icon-btn();
      width: 26px;
      min-height: 26px;
      border-radius: 6px;
      &:last-child:hover {
        color: var(--danger);
      }
    }
  }
  @media (max-height: 790px) {
    .rule-item {
      height: 32px;
    }
  }
  @container (max-width: 900px) {
    .row {
      gap: 9px;
      padding-inline: 6px;
    }
    .filters,
    .toolbar {
      gap: 5px;
    }
    .add-btn {
      padding-inline: 9px;
    }
    .scope-btn .label {
      display: none;
    }
  }
  @container (max-width: 680px) {
    .count {
      width: 30px;
      font-size: 0;
      gap: 0;
    }
    .mode-btn,
    .tool-btn {
      width: 28px;
    }
    .row {
      gap: 6px;
      grid-template-columns: 30px minmax(0, 1fr) 14px minmax(0, 1fr) 106px;
    }
  }
}
</style>
