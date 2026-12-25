<template>
  <div class="page--workbench">
    <ContextMenu />
    <SideBar
      :is-compact="isCompact"
      @toggle="isCompact = !isCompact"
      :agent-mode="info?.mode"
      @agent="open"
      @guide="showGuide = true"
    />
    <div class="workspace">
      <TitleBar :is-compact="isCompact">
        <ProxyBar v-if="state && tab === 'rules'" />
        <NetworkBar
          ref="networkBar"
          v-else-if="state"
        />
      </TitleBar>
      <p
        v-if="issue"
        class="error-tip"
      >
        {{ issue }}
      </p>
      <p
        v-if="!issue && state && (state.overrides?.length || state.managed)"
        class="live-strip"
        role="status"
      >
        <span
          v-if="state.overrides?.length"
          class="item"
          :data-tip="state.overrides.map((item) => item.label + ' · ' + until(item.expiresAt)).join('\n')"
        >
          临时规则 {{ state.overrides.length }} 段生效中，优先于当前环境，到期自动撤销
          <button
            class="link-btn"
            :disabled="isBusy"
            @click="run({ kind: 'clearOverrides' })"
          >
            全部撤销
          </button>
        </span>
        <span
          v-if="state.managed"
          class="item"
        >
          托管浏览器「{{ state.managed.profile }}」· {{ state.managed.pages }} 个标签页 ·
          {{ state.managed.proxyPort ? '使用代理规则 · ' + state.managed.proxyPort : '直连' }}
          <template v-if="state.managed.mocks">· 模拟 {{ state.managed.mocks }} 条</template>
          <button
            class="link-btn"
            :disabled="isBusy"
            @click="run({ kind: 'managed', action: 'show' })"
          >
            显示
          </button>
          <button
            class="link-btn"
            :disabled="isBusy"
            @click="run({ kind: 'managed', action: 'close' })"
          >
            关闭
          </button>
        </span>
      </p>
      <main
        v-if="state && !issue"
        class="content"
      >
        <Network
          ref="network"
          v-show="tab === 'network'"
          :is-compact="isCompact"
          @create="editRule"
          @locate="(ruleId) => navigate({ panel: 'rules', ruleId })"
        />
        <RuleList
          ref="ruleList"
          v-show="tab === 'rules'"
          @edit="editRule"
          @requests="(ruleId) => navigate({ panel: 'network', ruleId })"
        />
        <RulePartsDialog
          v-if="draft?.action.kind === 'native' && draft.row"
          :row="draft.row"
          @close="draft = null"
        />
        <RuleDialog
          v-else-if="draft"
          :draft="draft"
          @close="draft = null"
        />
      </main>
    </div>
    <ProxySettings
      v-if="isSettingsOpen"
      @close="isSettingsOpen = false"
    />
    <HttpsDebug v-if="isHttpsOpen" />
    <ExportDialog
      v-if="exportKind"
      :kind="exportKind"
      @close="exportKind = null"
    />
    <AgentDialog
      v-if="isOpen && info"
      :info="info"
      :changing="changing"
      @change="change"
      @close="isOpen = false"
    />
    <ConfirmDialog
      v-if="prompt"
      :title="'Agent 请求 · ' + prompt.title"
      action="允许本次"
      @close="decide(false)"
      @confirm="decide(true)"
    >
      <div class="agent-detail">{{ prompt.detail }}</div>
    </ConfirmDialog>
    <GuideDialog
      v-if="showGuide"
      @close="showGuide = false"
    />
  </div>
</template>
<script lang="ts" setup>
/** 负责导航和内容区的布局。窗口跨过断点时切换侧栏，用户也能自行展开和收起。 */
import { nextTick, onBeforeUnmount, ref } from 'vue'
import ContextMenu from '@/renderer/component/ContextMenu.vue'
import type { Navigation } from '@/module/mcp'
import { useAgent } from '@/renderer/hook/use-agent'
import { useHttps } from '@/renderer/hook/use-https'
import AgentDialog from '@/renderer/view/AgentDialog.vue'
import ConfirmDialog from '@/renderer/component/ConfirmDialog.vue'
import type { Rule } from '@/module/rule'
import { workbench } from '@/renderer/store/workbench'
import { useTooltip } from '@/renderer/hook/use-tooltip'
import { useKeyboard } from '@/renderer/hook/use-keyboard'
import TitleBar from '@/renderer/view/TitleBar.vue'
import SideBar from '@/renderer/view/SideBar.vue'
import HttpsDebug from '@/renderer/view/HttpsDebug.vue'
import ExportDialog from '@/renderer/view/ExportDialog.vue'
import GuideDialog from '@/renderer/view/GuideDialog.vue'
import ProxyBar from '@/renderer/view/ProxyBar.vue'
import ProxySettings from '@/renderer/view/ProxySettings.vue'
import NetworkBar from '@/renderer/view/NetworkBar.vue'
import Network from '@/renderer/view/Network.vue'
import RulePartsDialog from '@/renderer/view/RulePartsDialog.vue'
import RuleDialog from '@/renderer/view/RuleDialog.vue'
import RuleList from '@/renderer/view/RuleList.vue'

const { state, issue, tab, subscribe, exportKind, isHttpsOpen, isSettingsOpen, run, isBusy } = workbench
const narrow = window.matchMedia('(max-width: 1100px)')
const isCompact = ref(narrow.matches)
const showGuide = ref(false)
const ruleList = ref<InstanceType<typeof RuleList>>()
const network = ref<InstanceType<typeof Network>>()
const networkBar = ref<InstanceType<typeof NetworkBar>>()
const { openSites, manage } = useHttps()
const navigate = async (input: Navigation) => {
  const { panel } = input
  if (panel === 'proxySettings') isSettingsOpen.value = true
  else if (panel === 'https') openSites()
  else if (panel === 'certificates') manage()
  else if (panel === 'guide') showGuide.value = true
  else if (
    panel === 'network' ||
    panel === 'browser' ||
    panel === 'mobile' ||
    panel === 'record' ||
    panel === 'edits'
  ) {
    tab.value = 'network'
    await nextTick()
    if (panel === 'network') return (await network.value?.navigate(input)) ?? false
    networkBar.value?.open(panel === 'browser' ? 'target' : panel)
  } else {
    tab.value = 'rules'
    await nextTick()
    return (await ruleList.value?.navigate(input)) ?? false
  }
  await nextTick()
  return true
}
const current = () => ({
  panel: document.querySelector('dialog[open]:last-of-type')?.getAttribute('aria-label') ?? tab.value,
  hasDraft: ruleList.value?.hasDraft ?? false,
  view: tab.value === 'rules' ? ruleList.value?.mode : undefined,
  requestId: tab.value === 'network' ? network.value?.current?.id : undefined,
  detailTab: tab.value === 'network' && network.value?.current ? network.value.detailTab : undefined,
  expanded: tab.value === 'network' && network.value?.current ? network.value.expanded : undefined
})
const { info, isOpen, open, change, changing, prompt, decide } = useAgent(current, navigate)
const draft = ref<Rule | null>(null)
const editRule = (rule: Rule) => {
  if (rule.action.kind === 'native' && rule.row && rule.row.start !== rule.row.end) {
    tab.value = 'rules'
    void ruleList.value?.locate(rule.row.start)
    return
  }
  draft.value = rule
}
const until = (at: number) =>
  new Date(at).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' }) + ' 到期'
const resetLayout = () => {
  isCompact.value = narrow.matches
}

narrow.addEventListener('change', resetLayout)
onBeforeUnmount(() => narrow.removeEventListener('change', resetLayout))
onBeforeUnmount(subscribe())
useKeyboard()
useTooltip()
</script>
<style lang="less" scoped>
.page--workbench {
  display: flex;
  height: 100%;
  background: var(--paper);

  .workspace {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
  }

  .agent-detail {
    white-space: pre-wrap;
    max-height: 45vh;
    overflow: auto;
    user-select: text;
  }

  .error-tip {
    margin: auto;
    color: var(--danger);
  }

  .live-strip {
    display: flex;
    gap: 16px;
    margin: 0;
    padding: 4px 16px;
    border-top: var(--hairline);
    background: var(--soft);
    color: var(--muted);
    font-size: 12px;

    .item {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .link-btn {
      padding: 0 4px;
      border: 0;
      background: none;
      color: var(--ink);
      font-size: 12px;
      text-decoration: underline;
      cursor: pointer;
      &:disabled {
        color: var(--subtle);
        cursor: default;
      }
    }
  }

  .content {
    display: flex;
    flex: 1;
    min-height: 0;
    border-top: var(--hairline);
  }
}
</style>
